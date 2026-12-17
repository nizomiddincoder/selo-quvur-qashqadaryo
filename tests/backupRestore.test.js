/**
 * ZAXIRA ↔ TIKLASH round-trip testi (audit O-03).
 *
 *  • src/config/backupTables.js sxemadagi HAR model bilan mos: model yo
 *    BACKUP_TABLES da, yo EXCLUDED_MODELS da (sababi bilan); ro'yxatda
 *    sxemada yo'q nom yoki takror yo'q;
 *  • alohida Postgres sxemasida (scratch) migratsiyalar qo'llanadi
 *    (scripts/migrate-deploy.js), ma'lumot to'ldiriladi, so'ng
 *    scripts/backup_database.js → ma'lumot buziladi → scripts/restore_database.js;
 *    har jadval qatorlar soni va tanlangan yozuvlar mazmuni asliga qaytadi;
 *  • yopilgan oy (closedPeriodId) sdelkasi ham zaxiraga tushadi va tiklanadi;
 *  • CLI zaxira BACKUPS_DIR (PERSISTENT_DATA_DIR) ga yoziladi, ./backups ga emas;
 *  • tiklangandan keyin ID hisoblagichlar sinxron (yangi yozuv to'qnashmaydi).
 *
 * Asosiy bazaga TEGILMAYDI — hamma ish `bkp_rt_<tasodifiy>` sxemasida, oxirida
 * DROP SCHEMA ... CASCADE.
 */
require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { PrismaClient } = require('@prisma/client');
const prisma = require('../src/config/database');
const { BACKUP_TABLES, EXCLUDED_MODELS, delegateName } = require('../src/config/backupTables');

const ROOT = path.join(__dirname, '..');

function withSchema(baseUrl, schema) {
  const u = new URL(baseUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
}

function runNode(script, args, env) {
  const r = spawnSync(process.execPath, [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf-8',
    timeout: 5 * 60 * 1000
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

async function runBackupRestoreTests() {
  console.log('\n==================================================');
  console.log('💾 RUNNING BACKUP ↔ RESTORE ROUND-TRIP TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── 1. Jadval ro'yxati ↔ schema.prisma ──
  const schemaSrc = fs.readFileSync(path.join(ROOT, 'prisma/schema.prisma'), 'utf-8');
  const models = [...schemaSrc.matchAll(/^model\s+(\w+)\s*\{/gm)].map(m => delegateName(m[1]));

  await test('backupTables: sxemadagi har model yo ro\'yxatda, yo EXCLUDED_MODELS da', async () => {
    const covered = new Set([...BACKUP_TABLES, ...Object.keys(EXCLUDED_MODELS)]);
    const missing = models.filter(m => !covered.has(m));
    assert.deepStrictEqual(missing, [], `zaxiraga kiritilmagan modellar: ${missing.join(', ')}`);
  });
  await test('backupTables: ro\'yxatda sxemada yo\'q nom yoki takror yo\'q', async () => {
    const set = new Set(models);
    const unknown = BACKUP_TABLES.filter(t => !set.has(t));
    assert.deepStrictEqual(unknown, [], `sxemada yo'q: ${unknown.join(', ')}`);
    assert.strictEqual(new Set(BACKUP_TABLES).size, BACKUP_TABLES.length, 'takror nomlar bor');
    for (const t of BACKUP_TABLES) assert.ok(prisma[t] && typeof prisma[t].findMany === 'function', `Prisma Client'da ${t} yo'q`);
  });
  await test('backupTables: audit O-03 da yo\'q deyilgan jadvallar endi ro\'yxatda', async () => {
    for (const t of ['closedPeriod', 'dealPayment', 'warehouse', 'oneCProductMap', 'smsCampaign', 'smsMessage',
      'attendanceRecord', 'exchangeRate', 'userSessionLog', 'auditLogRaw', 'errorLog']) {
      assert.ok(BACKUP_TABLES.includes(t), `${t} ro'yxatda yo'q`);
    }
  });

  // ── 2. Round-trip — alohida sxemada ──
  const baseUrl = process.env.DATABASE_URL || '';
  if (!/^postgres(ql)?:\/\//.test(baseUrl)) {
    console.log('  ⏭  DATABASE_URL PostgreSQL emas — round-trip o\'tkazib yuborildi');
    console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
    if (failed > 0) throw new Error(`${failed} backup/restore test(s) failed`);
    return;
  }

  const rnd = crypto.randomBytes(4).toString('hex');
  const schema = `bkp_rt_${rnd}`;
  const scratchUrl = withSchema(baseUrl, schema);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'selo-bkp-'));
  const env = {
    DATABASE_URL: scratchUrl,
    DIRECT_URL: scratchUrl,
    PERSISTENT_DATA_DIR: tmpDir,
    NODE_ENV: 'test',
    BACKUP_ENCRYPTION_KEY: '' // ochiq JSON — testda mazmunini o'qiymiz
  };
  let scratch = null;

  try {
    await prisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);

    await test('migrate-deploy: bo\'sh sxemada barcha migratsiyalar qo\'llanadi (baseline\'siz)', async () => {
      const r = runNode('scripts/migrate-deploy.js', [], env);
      assert.strictEqual(r.status, 0, r.out.slice(-800));
      assert.ok(!/baseline deb belgilanadi/.test(r.out), 'bo\'sh bazada baseline qadami bo\'lmasligi kerak');
      assert.ok(/muvaffaqiyatli/.test(r.out), r.out.slice(-400));
    });

    scratch = new PrismaClient({ datasources: { db: { url: scratchUrl } } });

    // ── to'ldirish ──
    const t = await scratch.tenant.create({ data: { name: 'Zaxira Test', slug: `zaxira-${rnd}` } });
    const tid = t.id;
    const u = await scratch.user.create({ data: { tenantId: tid, email: `bk-${rnd}@test.local`, password: 'x', fullName: 'Zaxira Admin', role: 'admin' } });
    await scratch.userActivityLog.create({ data: { userId: u.id, date: '2026-10-21', sessionStart: '2026-10-21T09:00:00.000Z', lastPing: '2026-10-21T10:00:00.000Z' } });
    await scratch.errorLog.create({ data: { tenantId: tid, method: 'GET', path: '/x', statusCode: 500, message: 'test' } });
    await scratch.auditLogRaw.create({ data: { action: 'TEST', userId: u.id } });
    await scratch.exchangeRate.create({ data: { ccy: 'USD', date: '2026-10-21', rate: 12800 } });
    const cp = await scratch.closedPeriod.create({ data: { tenantId: tid, title: '2026-yil Sentabr', month: '2026-09', endDate: new Date('2026-09-30T23:59:59Z'), summary: '{}' } });
    const co = await scratch.company.create({ data: { tenantId: tid, name: 'Kompaniya' } });
    const cl = await scratch.client.create({ data: { tenantId: tid, name: 'Mijoz 1', phone: '+998900000001', ownerId: u.id } });
    const ct = await scratch.contact.create({ data: { tenantId: tid, firstName: 'Ali', companyId: co.id } });
    const p = await scratch.pipeline.create({ data: { tenantId: tid, name: 'Voronka', isDefault: true } });
    const st = await scratch.pipelineStage.create({ data: { tenantId: tid, pipelineId: p.id, name: 'Yangi', order: 1 } });
    const openDeal = await scratch.deal.create({ data: { tenantId: tid, productName: 'Massajor', clientId: cl.id, contactId: ct.id, companyId: co.id, managerId: u.id, stageId: st.id, pipelineId: p.id } });
    const closedDeal = await scratch.deal.create({ data: { tenantId: tid, productName: 'Eski sdelka', clientId: cl.id, managerId: u.id, stageId: st.id, pipelineId: p.id, closedPeriodId: cp.id } });
    await scratch.dealPayment.create({ data: { tenantId: tid, dealId: openDeal.id, amount: 1000 } });
    await scratch.deliveryLog.create({ data: { tenantId: tid, dealId: openDeal.id } });
    await scratch.activityLog.create({ data: { tenantId: tid, dealId: openDeal.id, userId: u.id, action: 'created' } });
    await scratch.expense.create({ data: { tenantId: tid, description: 'Reklama', createdById: u.id } });
    await scratch.expense.create({ data: { tenantId: tid, description: 'Eski xarajat', closedPeriodId: cp.id } });
    const board = await scratch.taskBoard.create({ data: { tenantId: tid, name: 'Doska', createdById: u.id } });
    const col = await scratch.taskColumn.create({ data: { boardId: board.id, name: 'Yangi' } });
    await scratch.taskLabel.create({ data: { boardId: board.id, name: 'Muhim' } });
    await scratch.task.create({ data: { tenantId: tid, title: "Qo'ng'iroq", boardId: board.id, columnId: col.id, assignedToId: u.id } });
    await scratch.task.create({ data: { tenantId: tid, title: 'Eski vazifa', closedPeriodId: cp.id } });
    await scratch.companySettings.create({ data: { tenantId: tid, companyName: 'Zaxira Test' } });
    await scratch.telegramMessage.create({ data: { tenantId: tid, clientId: cl.id, messageId: `tg-${rnd}`, senderId: 's', recipientId: 'r', timestamp: new Date() } });
    await scratch.installment.create({ data: { tenantId: tid, dealId: openDeal.id, dueDate: new Date('2026-11-01T00:00:00Z') } });
    await scratch.productCatalog.create({ data: { tenantId: tid, name: 'Massajor' } });
    await scratch.shopir.create({ data: { tenantId: tid, name: 'Shopir 1' } });
    await scratch.ishonchFilial.create({ data: { tenantId: tid, name: 'Filial 1' } });
    await scratch.warehouse.create({ data: { tenantId: tid, name: 'Asosiy' } });
    await scratch.warehouseStock.create({ data: { tenantId: tid, warehouse: 'Asosiy', productName: 'Massajor', color: 'Qora', stock: 3 } });
    await scratch.oneCProductMap.create({ data: { tenantId: tid, externalId: `guid-${rnd}`, productName: 'Massajor' } });
    await scratch.warehouseLog.create({ data: { tenantId: tid, warehouse: 'Asosiy', productName: 'Massajor', color: 'Qora', changeQty: 3, action: 'in' } });
    await scratch.marketingLog.create({ data: { tenantId: tid, date: new Date('2026-10-01T00:00:00Z'), channel: 'instagram' } });
    await scratch.managerSalary.create({ data: { tenantId: tid, managerId: u.id } });
    await scratch.managerFine.create({ data: { tenantId: tid, managerId: u.id, month: '2026-10' } });
    await scratch.plan.create({ data: { tenantId: tid, title: 'Reja', creatorId: u.id } });
    await scratch.dealStageHistory.create({ data: { tenantId: tid, dealId: openDeal.id, toStageId: st.id, changedById: u.id } });
    await scratch.callLog.create({ data: { tenantId: tid, fromNumber: '1', toNumber: '2', managerId: u.id, clientId: cl.id } });
    await scratch.pushSubscription.create({ data: { tenantId: tid, userId: u.id, endpoint: `https://push.test/${rnd}`, keys: '{}' } });
    await scratch.userSessionLog.create({ data: { tenantId: tid, userId: u.id, date: '2026-10-21' } });
    await scratch.attendanceRecord.create({ data: { tenantId: tid, userId: u.id, date: '2026-10-21' } });
    const camp = await scratch.smsCampaign.create({ data: { tenantId: tid, name: 'Aksiya', text: 'Salom' } });
    await scratch.smsMessage.create({ data: { tenantId: tid, campaignId: camp.id, clientId: cl.id, phone: '998900000001', text: 'Salom' } });

    const countAll = async () => {
      const out = {};
      for (const tbl of BACKUP_TABLES) out[tbl] = await scratch[tbl].count();
      return out;
    };
    const before = await countAll();
    const seeded = Object.values(before).filter(n => n > 0).length;
    assert.ok(seeded >= 40, `kamida 40 jadval to'ldirilishi kerak edi, ${seeded} ta`);

    // ── zaxira ──
    let backupFile = null;
    let backup = null;
    await test('backup_database.js: BACKUPS_DIR (PERSISTENT_DATA_DIR) ga yozadi, ./backups ga emas', async () => {
      const r = runNode('scripts/backup_database.js', ['--plaintext'], env);
      assert.strictEqual(r.status, 0, r.out.slice(-800));
      backupFile = path.join(tmpDir, 'backups', 'full_backup_LATEST.json');
      assert.ok(fs.existsSync(backupFile), `fayl yo'q: ${backupFile}`);
      assert.ok(r.out.includes(path.join(tmpDir, 'backups')), 'chiqishda BACKUPS_DIR yo\'li bo\'lishi kerak');
      assert.ok(!r.out.includes(path.join(ROOT, 'backups')), './backups ga yozilmasligi kerak');
    });
    await test('backup: har jadval soni bazadagi bilan bir xil (yopilgan oy sdelkalari ham)', async () => {
      backup = JSON.parse(fs.readFileSync(backupFile, 'utf-8'));
      assert.strictEqual(backup.format, 'selo-full-backup');
      assert.deepStrictEqual(backup.tables, [...BACKUP_TABLES]);
      assert.deepStrictEqual(backup.recordsCount, before);
      assert.strictEqual(backup.recordsCount.deal, 2, 'closedPeriodId bor sdelka ham tushishi kerak');
      assert.ok(backup.data.deal.some(d => d.id === closedDeal.id && d.closedPeriodId === cp.id));
      assert.strictEqual(backup.recordsCount.task, 2);
      assert.strictEqual(backup.recordsCount.expense, 2);
    });

    // ── buzish ──
    await scratch.deal.update({ where: { id: openDeal.id }, data: { productName: 'BUZILGAN' } });
    await scratch.client.create({ data: { tenantId: tid, name: 'Ortiqcha mijoz' } });
    await scratch.warehouseStock.deleteMany({ where: { tenantId: tid } });
    await scratch.smsMessage.deleteMany({ where: { tenantId: tid } });
    await scratch.exchangeRate.update({ where: { ccy_date: { ccy: 'USD', date: '2026-10-21' } }, data: { rate: 1 } });

    // ── tiklash ──
    await test('restore_database.js: ALLOW_RESTORE/--yes siz rad etadi, bazaga tegmaydi', async () => {
      const r = runNode('scripts/restore_database.js', [backupFile], env);
      assert.notStrictEqual(r.status, 0);
      assert.strictEqual(await scratch.client.count(), before.client + 1, 'rad etilganda baza o\'zgarmasligi kerak');
    });
    await test('restore_database.js: zaxiradan tiklaydi (exit 0)', async () => {
      const r = runNode('scripts/restore_database.js', [backupFile, '--yes'], { ...env, ALLOW_RESTORE: 'true' });
      assert.strictEqual(r.status, 0, r.out.slice(-1200));
    });
    await test('restore: har jadval soni asliga qaytdi', async () => {
      const after = await countAll();
      assert.deepStrictEqual(after, before);
    });
    await test('restore: mazmun asliga qaytdi (sdelka nomi, yopilgan oy, ombor, SMS, kurs, foydalanuvchi)', async () => {
      const d1 = await scratch.deal.findUnique({ where: { id: openDeal.id } });
      assert.strictEqual(d1.productName, 'Massajor');
      assert.strictEqual(d1.clientId, cl.id);
      assert.strictEqual(d1.stageId, st.id);
      const d2 = await scratch.deal.findUnique({ where: { id: closedDeal.id } });
      assert.strictEqual(d2.closedPeriodId, cp.id);
      const ws = await scratch.warehouseStock.findFirst({ where: { tenantId: tid } });
      assert.ok(ws && ws.stock === 3 && ws.color === 'Qora');
      const sms = await scratch.smsMessage.findFirst({ where: { tenantId: tid } });
      assert.ok(sms && sms.campaignId === camp.id);
      const rate = await scratch.exchangeRate.findUnique({ where: { ccy_date: { ccy: 'USD', date: '2026-10-21' } } });
      assert.strictEqual(rate.rate, 12800);
      const usr = await scratch.user.findUnique({ where: { id: u.id } });
      assert.strictEqual(usr.email, u.email);
      assert.strictEqual(usr.password, 'x', 'parol hash\'i ham tiklanadi');
      assert.strictEqual(usr.createdAt.getTime(), u.createdAt.getTime(), 'DateTime maydon aniq tiklanadi');
      const ual = await scratch.userActivityLog.findFirst({ where: { userId: u.id } });
      assert.strictEqual(ual.sessionStart, '2026-10-21T09:00:00.000Z', 'ISO ko\'rinishdagi String maydon Date\'ga aylanmaydi');
    });
    await test('restore: ID hisoblagichlar sinxron — yangi yozuv to\'qnashmaydi', async () => {
      const c = await scratch.client.create({ data: { tenantId: tid, name: 'Yangi mijoz' } });
      assert.ok(c.id > cl.id);
    });
  } finally {
    if (scratch) await scratch.$disconnect().catch(() => {});
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(e => console.warn('  ⚠️ scratch sxema o\'chirilmadi:', e.message));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} backup/restore test(s) failed`);
}

module.exports = runBackupRestoreTests;

if (require.main === module) {
  runBackupRestoreTests()
    .then(() => prisma.$disconnect())
    .catch(err => { console.error(err); process.exit(1); });
}
