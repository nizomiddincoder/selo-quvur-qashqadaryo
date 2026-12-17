/**
 * SOZLAMALAR → INTEGRATSIYALAR (umumiy ko'rinish):
 *  • ro'yxat tarifga bog'liq (premium: AI bor, sayt/Eskiz yo'q; basic: faqat Yuboraman);
 *  • "Ulangan" CompanySettings'dan hisoblanadi, kalit/token javobda CHIQMAYDI;
 *  • boshqa kompaniyaning ulanishi ko'rinmaydi;
 *  • faqat admin (403);
 *  • "Kerakli vosita yo'qmi?" so'rovi: bo'sh — 400, to'g'ri — ActivityLog'ga yoziladi,
 *    so'rov matni integratsiyani "ulangan" qilib qo'ymaydi, kuniga 20 tadan ortig'i — 429.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');

const PORT = 3114;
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

module.exports = async function runIntegrationsOverviewTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🔌 SOZLAMALAR → INTEGRATSIYALAR');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const mkTenant = (n, plan) => prisma.tenant.create({ data: { name: 'Intg ' + n + stamp, slug: 'intg-' + n + stamp, plan } });
  const tA = await mkTenant('a', 'premium');
  const tB = await mkTenant('b', 'premium');
  const tC = await mkTenant('c', 'basic');
  let server;
  try {
    const mk = (tenantId, n, role) => prisma.user.create({ data: { tenantId, role, email: `intg-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk(tA.id, 'admin', 'admin');
    const mgr = await mk(tA.id, 'mgr', 'manager');
    const otherAdmin = await mk(tB.id, 'other', 'admin');
    const basicAdmin = await mk(tC.id, 'basic', 'admin');

    // A kompaniyada Umnico va SIP ulangan; B da hech narsa
    await prisma.companySettings.create({ data: {
      tenantId: tA.id, umnicoApiToken: 'SIR-umnico-123456', telephonyProvider: 'sipuni', telephonyApiKey: 'SIR-sip-abcdef'
    } });

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const get = (u, url) => fetch(BASE + url, { headers: { Authorization: `Bearer ${sign(u)}` } });
    const post = (u, url, body) => fetch(BASE + url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sign(u)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const overview = async (u) => {
      const r = await get(u, '/api/settings/integrations-overview');
      assert.strictEqual(r.status, 200);
      const text = await r.text();
      return { j: JSON.parse(text), text };
    };

    await test('1. Premium: tarifdagi integratsiyalar, kategoriyalar va havolalar', async () => {
      const { j } = await overview(admin);
      const keys = j.items.map(i => i.key);
      for (const k of ['instagram', 'telegramBot', 'wazzup', 'umnico', 'moizvonki', 'sip', 'yuboraman', 'ai', 'onec']) assert.ok(keys.includes(k), k + ' bo\'lishi kerak');
      assert.ok(!keys.includes('website') && !keys.includes('eskiz'), "sayt formasi va Eskiz faqat 'selo' tarifida");
      assert.ok(j.categories.length >= 4);
      assert.ok(j.items.every(i => i.href === '/integrations#intg-' + i.key));
    });

    await test('2. Ulanganlar CompanySettings\'dan, sirlar javobda yo\'q', async () => {
      const { j, text } = await overview(admin);
      const by = Object.fromEntries(j.items.map(i => [i.key, i]));
      assert.strictEqual(by.umnico.connected, true);
      assert.strictEqual(by.umnico.health, 'ok');
      assert.strictEqual(by.sip.connected, true);
      assert.strictEqual(by.sip.detail, 'sipuni');
      assert.strictEqual(by.moizvonki.connected, false);
      assert.strictEqual(by.onec.connected, false);
      assert.ok(j.connected >= 2);
      assert.ok(!text.includes('SIR-'), 'kalit/token javobga chiqmasin');
    });

    await test('3. Boshqa kompaniya ulanishi ko\'rinmaydi', async () => {
      const { j } = await overview(otherAdmin);
      const by = Object.fromEntries(j.items.map(i => [i.key, i]));
      assert.strictEqual(by.umnico.connected, false);
      assert.strictEqual(by.sip.connected, false);
    });

    await test('4. Basic tarif: faqat Yuboraman', async () => {
      const { j } = await overview(basicAdmin);
      assert.deepStrictEqual(j.items.map(i => i.key), ['yuboraman']);
    });

    await test('5. Admin bo\'lmagan xodim — 403', async () => {
      assert.strictEqual((await get(mgr, '/api/settings/integrations-overview')).status, 403);
      assert.strictEqual((await post(mgr, '/api/settings/integration-request', { text: 'Payme' })).status, 403);
    });

    await test('6. So\'rov: bo\'sh — 400, to\'g\'ri — jurnalga yoziladi', async () => {
      assert.strictEqual((await post(admin, '/api/settings/integration-request', { text: ' ' })).status, 400);
      const r = await post(admin, '/api/settings/integration-request', { text: '  Payme   va  Click  ' });
      assert.strictEqual(r.status, 200);
      const row = await prisma.activityLog.findFirst({ where: { tenantId: tA.id, action: 'integration_request' }, orderBy: { id: 'desc' } });
      assert.ok(row, 'ActivityLog yozuvi bor');
      assert.strictEqual(row.details, 'Payme va Click');
      assert.strictEqual(row.userId, admin.id);
    });

    await test('7. So\'rovdagi "yuboraman" so\'zi integratsiyani ulangan qilmaydi', async () => {
      const before = (await overview(otherAdmin)).j.items.find(i => i.key === 'yuboraman').connected;
      assert.strictEqual((await post(otherAdmin, '/api/settings/integration-request', { text: 'Yuboraman ulab bering' })).status, 200);
      const after = (await overview(otherAdmin)).j.items.find(i => i.key === 'yuboraman').connected;
      assert.strictEqual(after, before);
    });

    await test('8. Kuniga 20 tadan ortiq so\'rov — 429', async () => {
      const n = await prisma.activityLog.count({ where: { tenantId: tA.id, action: 'integration_request' } });
      await prisma.activityLog.createMany({ data: Array.from({ length: Math.max(0, 20 - n) }, (_, i) => ({ tenantId: tA.id, action: 'integration_request', details: 'x' + i })) });
      assert.strictEqual((await post(admin, '/api/settings/integration-request', { text: 'Bitrix24' })).status, 429);
    });
  } finally {
    if (server) server.kill();
    for (const t of [tA, tB, tC]) {
      const w = { tenantId: t.id };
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
  if (failed) throw new Error(failed + ' ta integratsiya testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
