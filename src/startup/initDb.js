const bcrypt = require('bcryptjs');
const prisma = require('../config/database');
const { ensureAuditTable } = require('../middleware/auditLog');
const runMigrations = require('../db-migrate');

// SXEMA (DDL) BU YERDA O'ZGARTIRILMAYDI. Ilgari shu faylda har boot'da
// `prisma db push --accept-data-loss` (child process) va xom
// `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` ro'yxati bajarilardi — maydon
// qayta nomlansa ustun so'zsiz o'chirilardi (audit O-01). Endi sxema faqat
// prisma/migrations/ dagi commit qilingan migratsiyalar bilan, server
// ishga tushishidan OLDIN (`scripts/migrate-deploy.js`, Procfile) qo'llanadi.
// Bu modul faqat MA'LUMOT bootstrap'i (tenant 1, admin, voronka, doska).

async function ensureDefaultTaskBoard() {
  try {
    const boardCount = await prisma.taskBoard.count({ where: { tenantId: 1 } }).catch(() => 0);
    if (boardCount === 0) {
      console.log('⚡ Seeding default Trello Task Board & Columns...');
      const admin = await prisma.user.findFirst({ where: { role: 'admin', tenantId: 1 } });
      const board = await prisma.taskBoard.create({
        data: {
          tenantId: 1,
          name: 'Asosiy Vazifalar',
          description: 'Kompaniyaning asosiy vazifalari va eslatmalari',
          color: '#007AFF',
          icon: 'fa-clipboard-list',
          isDefault: true,
          createdById: admin ? admin.id : null,
          columns: {
            create: [
              { name: 'Yangi', color: '#007AFF', icon: 'fa-inbox', order: 0 },
              { name: 'Jarayonda', color: '#F59E0B', icon: 'fa-spinner', order: 1 },
              { name: 'Kutilmoqda', color: '#8B5CF6', icon: 'fa-clock', order: 2 },
              { name: 'Yakunlandi', color: '#10B981', icon: 'fa-check-circle', order: 3 }
            ]
          }
        },
        include: { columns: true }
      }).catch(() => null);

      if (board && board.columns.length > 0) {
        const firstCol = board.columns[0];
        await prisma.task.updateMany({
          where: { boardId: null, tenantId: 1 },
          data: { boardId: board.id, columnId: firstCol.id }
        }).catch(() => {});
      }
      console.log('✅ Default Trello Task Board & Columns seeded.');
    }
  } catch (err) {
    console.warn('[Task Board Seed Notice]', err.message);
  }
}

// Every tenant-scoped table (User, CompanySettings, Pipeline, Expense, ...)
// has a foreign key to Tenant.id, defaulting to 1 wherever code doesn't set
// it explicitly. On a genuinely fresh database that row never existed —
// nothing ever created it — so every one of those inserts failed with
// "Foreign key constraint violated: ..._tenantId_fkey", including the admin
// user itself, silently leaving the database with no login possible at all.
// This must run before ensureDefaultSeed() (or anything else that writes
// tenantId: 1) on every boot; it's a no-op once tenant 1 exists.
async function ensureDefaultTenant() {
  try {
    const existing = await prisma.tenant.findUnique({ where: { id: 1 } }).catch(() => null);
    if (existing) return;
    console.log('⚡ Seeding default Tenant (id 1) into database...');
    await prisma.tenant.create({
      // Birinchi (o'z) korxona BUILD tarifini oladi (src/config/edition.js EDITION)
      data: { name: 'Selo Default Organization', slug: 'default', plan: require('../config/edition').EDITION, webhookToken: require('crypto').randomBytes(24).toString('base64url') }
    });
  } catch (err) {
    console.error('[Seed] Default tenant yaratishda xato:', err.message);
  }
}

// Tarif TENANT darajasida (Tenant.plan). Migratsiya mavjud tenantlarni
// 'legacy' deb belgilaydi (SQL build tarifini bilmaydi); bu yerda ular
// EDITION qiymatini oladi. Noma'lum/bo'sh plan ham shu yerda tuzatiladi —
// hasModule() oraliqda ham EDITION zaxirasiga qaytadi, ya'ni hech narsa
// yopilib qolmaydi. Har boot'da idempotent.
async function ensureTenantPlans() {
  try {
    const edition = require('../config/edition');
    const r = await prisma.tenant.updateMany({
      where: { plan: { notIn: edition.PLANS } },
      data: { plan: edition.EDITION }
    });
    if (r.count) {
      console.log(`✅ ${r.count} ta tenant tarifi '${edition.EDITION}' (build tarifi) qilib belgilandi`);
      require('../middleware/tenant').invalidateTenantCache();
    }
    // BITTA KOMPANIYA (mijoz o'rnatishi): CLIENT_PLAN=quvur bo'lsa 1-korxona shu tarifda ishlaydi
    // (tarif .env orqali, EDITION'ni qo'lda o'zgartirmasdan).
    const wanted = process.env.CLIENT_PLAN;
    if (wanted && edition.PLANS.includes(wanted)) {
      const u = await prisma.tenant.updateMany({ where: { id: 1, NOT: { plan: wanted } }, data: { plan: wanted } });
      if (u.count) { console.log(`✅ 1-korxona tarifi '${wanted}' (CLIENT_PLAN)`); require('../middleware/tenant').invalidateTenantCache(); }
    }
  } catch (err) {
    console.warn('[Seed] Tenant tariflari:', err.message);
  }
}

// Bootstraps ONLY the platform's own first tenant (id 1) and its first
// admin/platform-owner account on a genuinely empty database. This never
// imports any bulk demo dataset — a fresh sellable install self-heals its
// own admin/pipeline bootstrap on first boot via this function alone; no
// manual seed step exists or is needed. New customer organizations get
// their own Tenant + admin via the signup flow in auth.js, not through
// this function.
//
// FORCE_ADMIN_RESET=true — Railway/production uchun: mavjud admin parolini
// DEFAULT_ADMIN_PASSWORD bilan yangilaydi. Bir martalik ishlatiladi:
// reset bo'lgandan keyin env dan o'chirib tashlanadi (yoki false qilinadi).
async function ensureDefaultSeed() {
  try {
    const forceReset = process.env.FORCE_ADMIN_RESET === 'true';
    const adminEmail = process.env.DEFAULT_ADMIN_EMAIL || 'admin@selo.com';
    const adminPassword = process.env.DEFAULT_ADMIN_PASSWORD;

    if (forceReset && adminPassword) {
      console.log(`⚡ [FORCE_ADMIN_RESET] Admin parol yangilanmoqda: ${adminEmail} ...`);
      const hashedPass = await bcrypt.hash(adminPassword, 12);
      const updated = await prisma.user.upsert({
        where: { email: adminEmail },
        update: {
          password: hashedPass,
          role: 'admin',
          isActive: true,
          isPlatformOwner: true,
          tenantId: 1
        },
        create: {
          email: adminEmail,
          password: hashedPass,
          fullName: 'Administrator',
          role: 'admin',
          isActive: true,
          isPlatformOwner: true,
          tenantId: 1
        }
      }).catch(async () => {
        // upsert email unique constraint bilan ishlamaydigan holatda
        const existing = await prisma.user.findUnique({ where: { email: adminEmail } });
        if (existing) {
          return prisma.user.update({ where: { email: adminEmail }, data: { password: hashedPass, role: 'admin', isActive: true, isPlatformOwner: true } });
        }
        return prisma.user.create({
          data: { email: adminEmail, password: hashedPass, fullName: 'Administrator', role: 'admin', isActive: true, isPlatformOwner: true, tenantId: 1 }
        });
      });
      console.log(`✅ [FORCE_ADMIN_RESET] Admin yangilandi: ${adminEmail}`);
      console.log('   ⚠️  Xavfsizlik uchun FORCE_ADMIN_RESET env varni o\'chirib tashlang!');
    }

    const existingAdmin = await prisma.user.findFirst({
      where: { tenantId: 1, role: 'admin' }
    }).catch(() => null);

    if (!existingAdmin) {
      if (!adminPassword) {
        console.warn('[Seed] DEFAULT_ADMIN_PASSWORD env var sozlanmagan — birinchi admin avtomatik yaratilmadi. Uni .env ga qo\'yib qayta ishga tushiring, yoki qo\'lda migratsiya orqali yarating.');
        return;
      }
      console.log('⚡ Seeding default admin & pipeline into database...');
      const adminPass = await bcrypt.hash(adminPassword, 12);

      // Birinchi admin env'dagi parol bilan yaratiladi — birinchi kirishda uni
      // almashtirish majburiy (parol .env/Railway o'zgaruvchisida ochiq turadi).
      const seedUsers = [
        { tenantId: 1, isPlatformOwner: true, fullName: 'Administrator', email: adminEmail, password: adminPass, role: 'admin', mustChangePassword: true }
      ];
      if (process.env.DEFAULT_ADMIN2_EMAIL && process.env.DEFAULT_ADMIN2_PASSWORD) {
        const admin2Pass = await bcrypt.hash(process.env.DEFAULT_ADMIN2_PASSWORD, 12);
        seedUsers.push({ tenantId: 1, fullName: process.env.DEFAULT_ADMIN2_NAME || 'Administrator 2', email: process.env.DEFAULT_ADMIN2_EMAIL, password: admin2Pass, role: 'admin' });
      }

      await prisma.user.createMany({
        data: seedUsers,
        skipDuplicates: true
      }).catch(() => {});

      let pipeline = await prisma.pipeline.findFirst({ where: { tenantId: 1, isDefault: true } });
      if (!pipeline) {
        await prisma.pipeline.create({
          data: { tenantId: 1, name: 'Asosiy voronka', isDefault: true, color: '#007AFF', order: 1 }
        }).catch(() => null);
      }
      console.log('✅ Default admin & pipeline verified.');
    }
  } catch (err) {
    console.warn('[Seed Check Notice]', err.message || err);
  }
}

/**
 * Nuclear Wipe: Deletes all business data (deals, clients, debts, tasks, expenses, messages, logs)
 * while safely preserving Tenants, Users, Pipelines, and Settings.
 */
async function performNuclearClear(clientInstance) {
  const db = clientInstance || prisma;
  console.log('\n💣 [NUCLEAR CLEAR] Barcha biznes ma\'lumotlar (sdelkalar, qarzdorlar, xarajatlar...) tozalanmoqda...');

  // 1. Try single-statement PostgreSQL multi-table TRUNCATE CASCADE
  // Jadval nomlari — HAQIQIY (@@map) nomlar. Ilgari ro'yxatda mavjud bo'lmagan
  // "Notification"/"AuditLogRaw" bo'lgani uchun TRUNCATE doim xato berib,
  // sekin zaxira yo'lga tushardi (audit O-12).
  try {
    await db.$executeRawUnsafe(`
      TRUNCATE TABLE
        "Installment", "deal_stage_history", "DeliveryLog", "call_logs",
        "ActivityLog", "MarketingLog", "WarehouseLog", "stock_counts",
        "TaskActivity", "TaskAttachment", "TaskComment", "TaskChecklistItem", "TaskLabel", "Task",
        "TaskColumn", "TaskBoard",
        "InstagramMessage", "TelegramMessage",
        "OneCProductMap", "WarehouseStock", "ProductCatalog",
        "Expense", "ManagerFine", "ManagerSalary", "Plan",
        "push_subscriptions",
        "Deal", "contacts", "Client", "companies", "Shopir", "IshonchFilial",
        "sms_messages", "sms_campaigns", "attendance_records", "ClosedPeriod", "DealPayment",
        "user_session_logs", "session", "audit_logs"
      RESTART IDENTITY CASCADE;
    `);
    console.log('✅ [NUCLEAR CLEAR] PostgreSQL TRUNCATE CASCADE muvaffaqiyatli bajarildi.');
  } catch (err) {
    console.warn('⚠️ [NUCLEAR CLEAR] TRUNCATE CASCADE xatosi, reverse-order deleteMany ishlatilmoqda:', err.message?.slice(0, 100));
    
    // 2. Strict Child-to-Parent model deletion order
    const modelsToDelete = [
      'installment', 'dealStageHistory', 'deliveryLog', 'callLog',
      'activityLog', 'marketingLog', 'warehouseLog', 'stockCount',
      'taskActivity', 'taskAttachment', 'taskComment', 'taskChecklistItem', 'taskLabel', 'task',
      'taskColumn', 'taskBoard',
      'instagramMessage', 'telegramMessage',
      'oneCProductMap', 'warehouseStock', 'productCatalog',
      'expense', 'managerFine', 'managerSalary', 'plan',
      'pushSubscription', 'smsMessage', 'smsCampaign', 'attendanceRecord', 'dealPayment', 'closedPeriod',
      'deal', 'contact', 'client', 'company', 'shopir', 'ishonchFilial',
      'userSessionLog'
    ];

    for (const m of modelsToDelete) {
      try {
        if (db[m] && typeof db[m].deleteMany === 'function') {
          await db[m].deleteMany({});
        }
      } catch (delErr) {
        await db.$executeRawUnsafe(`DELETE FROM "${m}"`).catch(() => {});
      }
    }
  }

  // 3. Reset postgres sequences to start from 1
  const sequences = ['Client', 'Deal', 'Task', 'Expense', 'Installment', 'Shopir', 'IshonchFilial', 'TaskBoard', 'TaskColumn'];
  for (const tbl of sequences) {
    await db.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"${tbl}"', 'id'), 1, false)`
    ).catch(() => {});
  }
  console.log('✅ [NUCLEAR CLEAR] CRM muvaffaqiyatli 0 ga tushirildi!\n');
}

const { seedFullBusinessData } = require('./seedService');

/**
 * Run all database initialization and bootstrap tasks
 */
async function initializeDatabase() {
  await ensureDefaultTenant();
  await ensureTenantPlans();
  await runMigrations(prisma);
  await ensureAuditTable();
  await ensureDefaultTaskBoard();
  await ensureDefaultSeed();

  // NOTE: this used to auto-detect "stale demo debtors" and force-reseed
  // the database with a hardcoded presentation dataset (exactly 4 Nasiya
  // deals worth 6.5M, 5.7M debt across 6 clients) on every single boot —
  // meaning any real client data that drifted from those exact numbers
  // got nuked and replaced with fake demo data automatically. Removed for
  // this clean install: a fresh boot now only bootstraps tenant/admin/
  // pipeline/task-board (see above) and never touches business data after
  // that. Manual demo seeding is still available via `node seed-data.js`
  // (HTTP "emergency-wipe" endpoint olib tashlangan — tozalash faqat
  // konsoldan: scripts/reset-data.js, _guard.js himoyasi bilan.)
}

module.exports = {
  initializeDatabase,
  ensureTenantPlans,
  ensureDefaultTaskBoard,
  ensureDefaultSeed,
  performNuclearClear,
  seedFullBusinessData
};


