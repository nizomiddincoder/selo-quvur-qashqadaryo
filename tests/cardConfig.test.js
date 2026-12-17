/**
 * SDELKA KARTOCHKASI → "Tashqi kartochka" sozlamasi (CompanySettings.cardConfig):
 *  • oqi(): buzilgan/bo'sh config — standart; noma'lum kalit va boolean bo'lmagan qiymat tashlanadi;
 *  • qo'lda qo'shilgan maydonlar (c_xxxx) qabul qilinadi, ko'pi bilan 25 ta;
 *  • GET katalog + guruhlarni qaytaradi; PATCH faqat admin (403), boshqa kompaniyaga ta'sir qilmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const cardConfig = require('../src/config/cardConfig');

const PORT = 3115;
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

module.exports = async function runCardConfigTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🪪 SDELKA KARTOCHKASI SOZLAMASI');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  // ── Toza funksiyalar (serversiz) ──
  await test('1. Buzilgan/bo\'sh config — standart', async () => {
    const std = cardConfig.standart();
    assert.deepStrictEqual(cardConfig.oqi(null), std);
    assert.deepStrictEqual(cardConfig.oqi('{buzuq json'), std);
    assert.deepStrictEqual(cardConfig.oqi(42), std);
    assert.strictEqual(std.fields.clientName, true);
    assert.strictEqual(std.fields.source, false);
    assert.strictEqual(std.fields.manager, false);
  });

  await test('2. Noma\'lum kalit va boolean bo\'lmagan qiymat tashlanadi; c_xxxx qabul qilinadi', async () => {
    const c = cardConfig.oqi({ fields: { source: true, phone: 'ha', hack: true, c_abcd1: true, 'c_A!': true, c_x2: true, c_long: 'x' } });
    assert.strictEqual(c.fields.source, true);
    assert.strictEqual(c.fields.phone, true, 'string qiymat standartni o\'zgartirmaydi');
    assert.ok(!('hack' in c.fields));
    assert.strictEqual(c.fields.c_abcd1, true);
    assert.ok(!('c_A!' in c.fields) && !('c_x2' in c.fields) && !('c_long' in c.fields));
  });

  await test('3. Qo\'lda qo\'shilgan maydonlar ko\'pi bilan 25 ta', async () => {
    const f = {};
    for (let i = 0; i < 40; i++) f['c_k' + String(i).padStart(3, '0')] = true;
    const c = cardConfig.oqi({ fields: f });
    assert.strictEqual(Object.keys(c.fields).filter(k => k.startsWith('c_')).length, 25);
  });

  // ── HTTP ──
  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const mkTenant = (n) => prisma.tenant.create({ data: { name: 'Card ' + n + stamp, slug: 'card-' + n + stamp, plan: 'premium' } });
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  let server;
  try {
    const mk = (tenantId, n, role) => prisma.user.create({ data: { tenantId, role, email: `card-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk(tA.id, 'admin', 'admin');
    const mgr = await mk(tA.id, 'mgr', 'manager');
    const otherAdmin = await mk(tB.id, 'other', 'admin');

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = (u, method, body) => fetch(BASE + '/api/settings/card-config', {
      method,
      headers: { Authorization: `Bearer ${sign(u)}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });

    await test('4. GET: standart config, katalog va guruhlar', async () => {
      const r = await call(mgr, 'GET');
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      assert.deepStrictEqual(j.config, cardConfig.standart());
      assert.ok(j.katalog.some(m => m.key === 'source' && m.group === 'ish'));
      const gk = j.groups.map(g => g.key);
      assert.ok(j.katalog.every(m => gk.includes(m.group)), 'har bir maydon guruhi mavjud');
    });

    await test('5. PATCH faqat admin — menejerga 403', async () => {
      assert.strictEqual((await call(mgr, 'PATCH', { config: { fields: { source: true } } })).status, 403);
    });

    await test('6. Admin saqlaydi; boshqa kompaniyaga ta\'sir qilmaydi', async () => {
      const r = await call(admin, 'PATCH', { config: { fields: { source: true, manager: true, tags: false, c_kafolat1: true, hack: true } } });
      assert.strictEqual(r.status, 200);
      const j = await (await call(admin, 'GET')).json();
      assert.strictEqual(j.config.fields.source, true);
      assert.strictEqual(j.config.fields.tags, false);
      assert.strictEqual(j.config.fields.c_kafolat1, true);
      assert.ok(!('hack' in j.config.fields));
      const o = await (await call(otherAdmin, 'GET')).json();
      assert.deepStrictEqual(o.config, cardConfig.standart());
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
      await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
      await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
      await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta kartochka sozlamasi testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
