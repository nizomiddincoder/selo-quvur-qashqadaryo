/**
 * TAHLIL SAHIFASI JOYLASHUVI (vidjetlarni sozlash):
 *  • sanitize — noma'lum kalit/qiymat saqlanmaydi, rang faqat palitradan, tutuq belgisi
 *    yo'qolmaydi, HTML belgilar olib tashlanadi;
 *  • har bir xodim (operator ham) o'z joylashuvini saqlaydi, kompaniya
 *    standartini faqat admin o'zgartiradi (403);
 *  • shaxsiy joylashuv kompaniya standartidan ustun, DELETE — standartga qaytaradi;
 *  • kompaniyalar bir-birining joylashuvini ko'rmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const dl = require('../src/services/dashboardLayout');

const PORT = 3112;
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

module.exports = async function runDashboardLayoutTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🧩 TAHLIL SAHIFASI: VIDJETLARNI SOZLASH');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  await test('1. sanitize: faqat ruxsat etilgan maydonlar, nom tozalanadi', async () => {
    const out = dl.sanitize({
      leadlar: { visible: false, size: 'sm', order: 3, label: "So'rovlar <b>\"x\"</b>", evil: 'yo' },
      kassa: { size: 'giant', order: -1, visible: 'ha', color: 'url(javascript:x)' },
      zakazlar: { color: 'green' },
      'bad-key': { visible: true },
      arr: [1, 2],
      __leadStatusStages: { hidden: [5, '7', -1, 'a', 5, 0] },
      __leadSources: { hidden: ['office', 'office', 'BAD', '<x>', 3, 'boshqa'] }
    });
    assert.deepStrictEqual(out.leadlar, { visible: false, size: 'sm', order: 3, label: 'Soʼrovlar bx/b' });
    assert.deepStrictEqual(out.kassa, {}, 'rang faqat palitradan');
    assert.deepStrictEqual(out.zakazlar, { color: 'green' });
    assert.ok(!('bad-key' in out) && !('arr' in out));
    assert.deepStrictEqual(out.__leadStatusStages.hidden, [5, 7]);
    assert.deepStrictEqual(out.__leadSources.hidden, ['office', 'boshqa'], 'manba kalitlari faqat kichik lotin harflar');
    assert.strictEqual(dl.parse('{buzuq'), null);
    assert.strictEqual(dl.parse('[1]'), null);
  });

  await test('2. effective: shaxsiy > kompaniya > standart', async () => {
    assert.strictEqual(dl.effective({ a: {} }, { b: {} }).source, 'personal');
    assert.strictEqual(dl.effective({ a: {} }, null).source, 'company');
    assert.deepStrictEqual(dl.effective(null, null), { widgets: {}, source: 'default' });
  });

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const mkTenant = (n) => prisma.tenant.create({ data: { name: 'Tahlil joylashuv ' + n + stamp, slug: 'dash-layout-' + n + stamp, plan: 'premium' } });
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  let server;
  try {
    const mk = (tenantId, n, role) => prisma.user.create({ data: { tenantId, role, email: `dlay-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk(tA.id, 'admin', 'admin');
    const op = await mk(tA.id, 'op', 'operator');
    const mgr = await mk(tA.id, 'mgr', 'manager');
    const otherAdmin = await mk(tB.id, 'other', 'admin');

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = async (u, method, body) => {
      const r = await fetch(BASE + '/api/settings/dashboard-layout', { method, headers: { Authorization: `Bearer ${sign(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch (_) { /* bo'sh */ }
      return { s: r.status, j };
    };

    await test('3. Hech narsa saqlanmagan — standart', async () => {
      const r = await call(op, 'GET');
      assert.strictEqual(r.s, 200);
      assert.strictEqual(r.j.source, 'default');
      assert.strictEqual(r.j.canEditCompany, false);
    });

    await test('4. Operator kompaniya standartini o\'zgartira olmaydi, o\'zinikini saqlaydi', async () => {
      assert.strictEqual((await call(op, 'PATCH', { scope: 'company', widgets: { leadlar: { visible: false } } })).s, 403);
      const r = await call(op, 'PATCH', { widgets: { opVazifalar: { size: 'lg', label: 'Ishlarim' }, 'x y': {} } });
      assert.strictEqual(r.s, 200);
      assert.deepStrictEqual(r.j.widgets, { opVazifalar: { size: 'lg', label: 'Ishlarim' } });
      const g = await call(op, 'GET');
      assert.strictEqual(g.j.source, 'personal');
      assert.strictEqual(g.j.widgets.opVazifalar.label, 'Ishlarim');
      assert.strictEqual((await call(op, 'PATCH', { widgets: [1] })).s, 400);
    });

    await test('5. Admin kompaniya standarti: shaxsiysi yo\'qlarga amal qiladi, shaxsiy ustun', async () => {
      const r = await call(admin, 'PATCH', { scope: 'company', widgets: { kassa: { visible: false }, leadlar: { order: 2 } } });
      assert.strictEqual(r.s, 200);
      const m = await call(mgr, 'GET');
      assert.strictEqual(m.j.source, 'company');
      assert.strictEqual(m.j.widgets.kassa.visible, false);
      const o = await call(op, 'GET');
      assert.strictEqual(o.j.source, 'personal', 'operatorning shaxsiysi saqlanib qolishi kerak');
      assert.strictEqual(o.j.company.kassa.visible, false);
    });

    await test('6. DELETE — kompaniya standartiga qaytadi', async () => {
      assert.strictEqual((await call(op, 'DELETE')).s, 200);
      const o = await call(op, 'GET');
      assert.strictEqual(o.j.source, 'company');
      assert.strictEqual(o.j.hasPersonal, false);
    });

    await test('7. Boshqa kompaniya bu joylashuvni ko\'rmaydi', async () => {
      const r = await call(otherAdmin, 'GET');
      assert.strictEqual(r.s, 200);
      assert.strictEqual(r.j.source, 'default');
      assert.deepStrictEqual(r.j.company, {});
    });
  } finally {
    if (server) server.kill();
    for (const t of [tA, tB]) {
      const w = { tenantId: t.id };
      await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
      const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
      await prisma.auditLogRaw.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
      await prisma.user.deleteMany({ where: w }).catch(() => {});
      await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta joylashuv testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
