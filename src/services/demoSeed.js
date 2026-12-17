/**
 * NAMUNA (DEMO) MA'LUMOTLAR — yangi ro'yxatdan o'tgan korxona uchun
 * ═══════════════════════════════════════════════════════════════
 * /register sahifasidagi "Namuna ma'lumotlar bilan" belgisi qo'yilsa,
 * korxona bo'sh emas, "jonli" CRM bilan boshlaydi: bir nechta mijoz, turli
 * bosqichlardagi sdelkalar, vazifalar va xarajatlar. Nomlar UMUMIY —
 * biror aniq korxonaning mahsulot/filial nomlari yo'q.
 *
 * Hamma yozuv faqat berilgan tenantId bilan yaratiladi va ro'yxatdan
 * o'tish tranzaksiyasi (tx) ichida ishlaydi: biror qadam xato bersa —
 * korxona umuman yaratilmaydi, yarim-yorti holat qolmaydi.
 *
 * Bu modul src/startup/seedService.js (platformaning o'z taqdimot to'plami)
 * bilan bog'liq emas va unga o'xshab boot'da ishlamaydi.
 */
const { statusForStage } = require('./dealStage');

const DAY = 86400000;
const daysAgo = (n, hour = 10) => { const d = new Date(Date.now() - n * DAY); d.setHours(hour, 0, 0, 0); return d; };
const daysAhead = (n, hour = 10) => { const d = new Date(Date.now() + n * DAY); d.setHours(hour, 0, 0, 0); return d; };

const CLIENTS = [
  { name: 'Aziz Karimov',      phone: '+998901112233', city: 'Toshkent',  company: 'Karimov savdo' },
  { name: 'Nilufar Rashidova', phone: '+998933334455', city: 'Samarqand', company: null },
  { name: 'Bobur Toshmatov',   phone: '+998971234567', city: 'Buxoro',    company: 'Toshmatov MChJ' },
  { name: 'Dilnoza Yusupova',  phone: '+998909876543', city: 'Toshkent',  company: null },
  { name: 'Sardor Nazarov',    phone: '+998935551122', city: 'Farg\'ona', company: 'Nazarov servis' },
  { name: 'Madina Qodirova',   phone: '+998998887766', city: 'Andijon',   company: null },
  { name: 'Jasur Abdullayev',  phone: '+998911223344', city: 'Namangan',  company: 'Abdullayev va hamkorlar' }
];

// [mahsulot/xizmat nomi, summa, bosqich turi (kind), mijoz indeksi, necha kun oldin, to'langan]
const DEALS = [
  ['Ofis mebeli to\'plami',        4800000, 'new',         0, 0,  0],
  ['Veb-sayt yaratish',            6500000, 'new',         1, 1,  0],
  ['Konsalting xizmati (1 oy)',    2500000, 'negotiation', 2, 2,  0],
  ['Reklama banneri (3 dona)',     1200000, 'negotiation', 3, 3,  0],
  ['Kompyuter jihozlari',          9800000, 'no_answer',   4, 4,  0],
  ['Yetkazib berish shartnomasi',  3200000, 'callback',    5, 5,  0],
  ['Ombor tokchalari',             2900000, 'callback',    6, 6,  0],
  ['Brend dizayni paketi',         3600000, 'won',         0, 8,  3600000],
  ['Xodimlar treningi',            1800000, 'won',         1, 10, 1800000],
  ['Yillik xizmat ko\'rsatish',    7200000, 'won',         2, 12, 7200000],
  ['Sovutish tizimi o\'rnatish',   5400000, 'lost',        3, 9,  0],
  ['Mobil ilova (bosqich 1)',      8900000, 'nasiya',      4, 7,  3000000],
  ['Savdo uskunalari',             4100000, 'debtor',      5, 14, 2000000]
];

const TASKS = [
  { title: 'Mijozga qayta qo\'ng\'iroq qilish',  actionType: 'Aloqaga chiqish', priority: 'high',   due: 0, deal: 5, client: 5 },
  { title: 'Tijorat taklifini yuborish',         actionType: 'Taklif yuborish', priority: 'medium', due: 1, deal: 2, client: 2 },
  { title: 'Shartnoma loyihasini tayyorlash',    actionType: 'Hujjat',          priority: 'high',   due: 2, deal: 3, client: 3 },
  { title: 'Namuna mahsulotni ko\'rsatish',      actionType: 'Uchrashuv',       priority: 'medium', due: 3, deal: 0, client: 0 },
  { title: 'Qarzdorlik bo\'yicha eslatma',       actionType: 'Aloqaga chiqish', priority: 'urgent', due: 0, deal: 12, client: 5 }
];

const EXPENSES = [
  { description: 'Ofis ijarasi (oylik)',       amount: 3500000, category: 'ofis',      days: 5 },
  { description: 'Yetkazib berish transporti', amount: 450000,  category: 'transport', days: 3 },
  { description: 'Ijtimoiy tarmoq reklamasi',  amount: 800000,  category: 'marketing', days: 1 }
];

/**
 * @param {object} tx   Prisma tranzaksiya mijozi (yoki prisma)
 * @param {object} p    { tenantId, adminId, pipelineId, stages }
 *                      stages — pipeline bosqichlari (kind bilan)
 */
async function seedDemoData(tx, { tenantId, adminId, pipelineId, stages }) {
  if (!tenantId || !pipelineId || !Array.isArray(stages) || !stages.length) {
    throw new Error('demoSeed: tenantId, pipelineId va stages majburiy');
  }
  const byKind = {};
  for (const st of stages) if (st.kind && !byKind[st.kind]) byKind[st.kind] = st;
  const fallbackStage = stages.find(s => s.isDefault) || stages[0];
  // Tarifda yo'q bosqich (masalan basic'da nasiya) — standart bosqichga tushadi
  const stageFor = (kind) => byKind[kind] || fallbackStage;

  const clients = [];
  for (let i = 0; i < CLIENTS.length; i++) {
    const c = CLIENTS[i];
    clients.push(await tx.client.create({
      data: { tenantId, name: c.name, phone: c.phone, city: c.city, company: c.company, ownerId: adminId, createdAt: daysAgo(15 - i) }
    }));
  }

  const deals = [];
  for (const [productName, amount, kind, ci, ago, paid] of DEALS) {
    const stage = stageFor(kind);
    const status = statusForStage(stage);
    deals.push(await tx.deal.create({
      data: {
        tenantId, productName, title: productName, amount, paidAmount: paid, quantity: 1,
        status, closedAt: status === 'new' ? null : daysAgo(ago),
        clientId: clients[ci].id, managerId: adminId, ownerId: adminId,
        stageId: stage.id, pipelineId, source: 'oddiy',
        createdAt: daysAgo(ago), stageUpdatedAt: daysAgo(Math.max(0, ago - 1))
      }
    }));
  }

  const tasks = [];
  for (const t of TASKS) {
    const deal = deals[t.deal] || null;
    tasks.push(await tx.task.create({
      data: {
        tenantId, title: t.title, actionType: t.actionType, priority: t.priority,
        dueDate: daysAhead(t.due, 11), dueTime: '11:00',
        dealId: deal ? deal.id : null, clientId: clients[t.client] ? clients[t.client].id : null,
        assignedToId: adminId, createdById: adminId
      }
    }));
  }

  const expenses = [];
  for (const e of EXPENSES) {
    expenses.push(await tx.expense.create({
      data: { tenantId, description: e.description, amount: e.amount, category: e.category, date: daysAgo(e.days), createdById: adminId }
    }));
  }

  return { clients: clients.length, deals: deals.length, tasks: tasks.length, expenses: expenses.length };
}

module.exports = { seedDemoData };
