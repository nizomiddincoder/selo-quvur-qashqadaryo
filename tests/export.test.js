/**
 * EXCEL YUKLAB OLISH (Tizim sozlamalari → Yuklab olish):
 *  • /summary — tarifdagi bo'limlar va davrdagi yozuvlar soni;
 *  • sheets=... — faqat tanlangan varaqlar, noma'lum bo'lim — 400;
 *  • "Sotib olganlar" faqat sotilgan sdelkalarni beradi;
 *  • faqat admin (403), boshqa kompaniya ma'lumoti chiqmaydi.
 * Shu bilan birga: Tahlil sahifasida "Boshqa manbalar" kanali — hech bir
 * ma'lum kanalga tushmagan leadlar yo'qolmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');

const PORT = 3113;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' },
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let tries = 0;
    const tick = async () => {
      try { await fetch(`${BASE}/login`); return resolve(proc); } catch (_) { /* hali tayyor emas */ }
      if (++tries > 80) { proc.kill(); return reject(new Error('Server ishga tushmadi')); }
      setTimeout(tick, 250);
    };
    tick();
  });
}

module.exports = async function runExportTests() {
  console.log('\n' + '='.repeat(50));
  console.log('📥 EXCEL YUKLAB OLISH: BO\'LIMLARNI TANLASH');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const mkTenant = (n) => prisma.tenant.create({ data: { name: 'Eksport ' + n + stamp, slug: 'export-' + n + stamp, plan: 'premium' } });
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  let server;
  try {
    const mk = (tenantId, n, role) => prisma.user.create({ data: { tenantId, role, email: `exp-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk(tA.id, 'admin', 'admin');
    const mgr = await mk(tA.id, 'mgr', 'manager');
    const otherAdmin = await mk(tB.id, 'other', 'admin');

    const cA = await prisma.client.create({ data: { tenantId: tA.id, name: 'Xaridor A', phone: '+998901110001' } });
    await prisma.deal.create({ data: { tenantId: tA.id, clientId: cA.id, productName: 'Divan', amount: 500, status: 'won', source: 'instagram', closedAt: new Date() } });
    await prisma.deal.create({ data: { tenantId: tA.id, clientId: cA.id, productName: 'Stol', amount: 300, status: 'new', source: 'tavsiya' } });
    await prisma.deal.create({ data: { tenantId: tA.id, clientId: cA.id, productName: 'Kreslo', amount: 200, status: 'lost', source: 'oddiy' } });
    const cB = await prisma.client.create({ data: { tenantId: tB.id, name: 'Begona mijoz', phone: '+998901110002' } });
    await prisma.deal.create({ data: { tenantId: tB.id, clientId: cB.id, productName: 'Begona', amount: 999, status: 'won', source: 'instagram', closedAt: new Date() } });

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const get = (u, url) => fetch(BASE + url, { headers: { Authorization: `Bearer ${sign(u)}` } });
    const book = async (r) => XLSX.read(Buffer.from(await r.arrayBuffer()), { type: 'buffer' });
    const rowsOf = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1 });

    await test('1. /summary — bo\'limlar va shu kompaniyaning sonlari', async () => {
      const r = await get(admin, '/api/export/summary?filter=all');
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      const by = Object.fromEntries(j.sheets.map(s => [s.key, s.count]));
      assert.strictEqual(by.leads, 3);
      assert.strictEqual(by.won, 1, 'faqat sotilgan sdelka');
      assert.strictEqual(by.clients, 1, 'boshqa kompaniya mijozi sanalmaydi');
      assert.ok('calls' in by, "qo'ng'iroqlar bo'limi tarifda bor");
    });

    await test('2. sheets=won,leads — faqat shu varaqlar, sotilganlar to\'g\'ri', async () => {
      const r = await get(admin, '/api/export/excel?filter=all&sheets=won,leads');
      assert.strictEqual(r.status, 200);
      assert.match(r.headers.get('content-type') || '', /spreadsheetml/);
      const wb = await book(r);
      assert.deepStrictEqual(wb.SheetNames, ['Sotib olganlar', 'Leadlar']);
      const won = rowsOf(wb, 'Sotib olganlar').slice(1).filter(x => typeof x[0] === 'number');
      assert.strictEqual(won.length, 1);
      assert.strictEqual(won[0][3], 'Divan');
      const leads = rowsOf(wb, 'Leadlar').slice(1);
      assert.strictEqual(leads.length, 3);
      assert.ok(!JSON.stringify(rowsOf(wb, 'Leadlar')).includes('Begona'), 'boshqa kompaniya sdelkasi chiqmasin');
    });

    await test('3. Bitta bo\'lim — fayl nomi bo\'lim nomi bilan, varaq nomi 31 belgidan oshmaydi', async () => {
      const r = await get(admin, '/api/export/excel?filter=all&sheets=calls');
      assert.strictEqual(r.status, 200);
      assert.match(r.headers.get('content-disposition') || '', /SELO_Qo_ng_iroqlar_ovozli_yozuvlar_\d{4}-\d{2}-\d{2}\.xlsx/);
      const wb = await book(r);
      assert.strictEqual(wb.SheetNames[0], "Qo'ng'iroqlar (ovozli yozuvlar)");
    });

    await test('4. Noma\'lum bo\'lim — 400, bo\'sh ro\'yxat — 400', async () => {
      assert.strictEqual((await get(admin, '/api/export/excel?sheets=leads,parollar')).status, 400);
      assert.strictEqual((await get(admin, '/api/export/excel?sheets=,')).status, 400);
    });

    await test('5. Admin bo\'lmagan xodim yuklab ololmaydi (403)', async () => {
      assert.strictEqual((await get(mgr, '/api/export/summary')).status, 403);
      assert.strictEqual((await get(mgr, '/api/export/excel?sheets=leads')).status, 403);
    });

    await test('6. Boshqa kompaniya admini o\'zinikini ko\'radi', async () => {
      const j = await (await get(otherAdmin, '/api/export/summary?filter=all')).json();
      const by = Object.fromEntries(j.sheets.map(s => [s.key, s.count]));
      assert.strictEqual(by.leads, 1);
      assert.strictEqual(by.won, 1);
    });

    await test('7. Tahlil: noma\'lum manbali leadlar "Boshqa manbalar"da', async () => {
      const r = await get(admin, '/api/dashboard/kpis?filter=all');
      assert.strictEqual(r.status, 200);
      const k = await r.json();
      assert.strictEqual(k.sourceBreakdown.instagram.leads, 1);
      assert.strictEqual(k.sourceBreakdown.boshqa.leads, 2, "'tavsiya' va 'oddiy' yo'qolmasin");
      assert.strictEqual(k.sourcesCount.boshqa, 2);
    });
  } finally {
    if (server) server.kill();
    for (const t of [tA, tB]) {
      const w = { tenantId: t.id };
      await prisma.deal.deleteMany({ where: w }).catch(() => {});
      await prisma.client.deleteMany({ where: w }).catch(() => {});
      await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
      const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
      await prisma.auditLogRaw.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
      await prisma.user.deleteMany({ where: w }).catch(() => {});
      await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
      await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
      await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta eksport testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
