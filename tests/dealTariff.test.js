/**
 * SDELKA TARIFI testlari (Selo 1 / Selo 2 / Selo 3 / Individual).
 *
 *  • katalog: faqat 4 ta tarif, noto'g'ri qiymat rad etiladi;
 *  • API: tanlash, almashtirish, olib tashlash; noto'g'ri qiymat → 400 va
 *    bazada eski qiymat qoladi; o'zgarish sdelka tarixiga yoziladi;
 *  • tarifda modul yo'q bo'lsa maydon e'tiborsiz qoldiriladi;
 *  • oy yakuni (Tarix) hisobotida tariflar kesimi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { hasModule } = require('../src/config/edition');
const dealTariffs = require('../src/config/dealTariffs');

const PORT = 3100;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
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

async function api(token, method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* JSON emas */ }
  return { status: res.status, json };
}

async function runDealTariffTests() {
  console.log('\n==================================================');
  console.log('🏷️  RUNNING DEAL TARIFF TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  await test('katalog: Selo 1, Selo 2, Selo 3, Individual — boshqasi yo\'q', async () => {
    assert.deepStrictEqual(dealTariffs.TARIFFS.map(t => t.label), ['Selo 1', 'Selo 2', 'Selo 3', 'Individual']);
    assert.deepStrictEqual(dealTariffs.parse('selo2'), { ok: true, value: 'selo2' });
    assert.deepStrictEqual(dealTariffs.parse(''), { ok: true, value: null });
    assert.deepStrictEqual(dealTariffs.parse(null), { ok: true, value: null });
    for (const bad of ['Selo 1', 'selo4', 'SELO1', 5, {}, ['selo1'], 'individual ']) {
      assert.strictEqual(dealTariffs.parse(bad).ok, false, `rad etilishi kerak: ${JSON.stringify(bad)}`);
    }
    assert.throws(() => { dealTariffs.TARIFFS.push({ key: 'x' }); }, 'katalog o\'zgarmas bo\'lishi kerak');
  });

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'DT test ' + stamp, slug: 'dt-test-' + stamp } });
  const tenantIds = [t1.id];
  let server = null;

  try {
    const admin = await prisma.user.create({ data: {
      tenantId: t1.id, role: 'admin', email: `dt-admin-${stamp}@test.local`, fullName: 'DT admin', password: 'x', isActive: true
    } });
    const deal = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Selo CRM', amount: 3000000, managerId: admin.id } });
    const reload = () => prisma.deal.findUnique({ where: { id: deal.id } });
    const token = jwt.sign({ id: admin.id, pv: passwordVersion(admin.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    server = await startServer();
    const url = `/api/deals/${deal.id}`;

    if (!hasModule('tariffs')) {
      await test('tarifda modul yo\'q — tariff maydoni e\'tiborsiz qoldiriladi', async () => {
        const r = await api(token, 'PATCH', url, { tariff: 'selo1' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual((await reload()).tariff, null);
        assert.strictEqual((await api(token, 'PATCH', url, { tariff: 'yolg\'on' })).status, 200, 'modul yo\'q tarifda xato ham bermasligi kerak');
      });
    } else {
      await test('API: tarif tanlanadi va sdelka ro\'yxatida qaytadi', async () => {
        const r = await api(token, 'PATCH', url, { tariff: 'selo2' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual((await reload()).tariff, 'selo2');
        const one = await api(token, 'GET', url);
        assert.strictEqual(one.json.tariff, 'selo2');
      });
      await test('API: noto\'g\'ri tarif → 400, eski qiymat saqlanadi', async () => {
        for (const bad of ['selo4', 'Selo 2', 123]) {
          const r = await api(token, 'PATCH', url, { tariff: bad, notes: 'o\'zgarmasin' });
          assert.strictEqual(r.status, 400, `rad etilishi kerak: ${bad}`);
          assert.ok(/Selo 1/.test(r.json.message));
        }
        const d = await reload();
        assert.strictEqual(d.tariff, 'selo2');
        assert.notStrictEqual(d.notes, 'o\'zgarmasin', 'rad etilgan so\'rovning boshqa maydonlari ham yozilmasligi kerak');
      });
      await test('API: tarif almashtiriladi va olib tashlanadi; tarixga yoziladi', async () => {
        assert.strictEqual((await api(token, 'PATCH', url, { tariff: 'individual' })).status, 200);
        assert.strictEqual((await reload()).tariff, 'individual');
        assert.strictEqual((await api(token, 'PATCH', url, { tariff: null })).status, 200);
        assert.strictEqual((await reload()).tariff, null);
        const acts = await prisma.activityLog.findMany({ where: { dealId: deal.id, action: 'Tarif tanlandi' }, orderBy: { id: 'asc' } });
        assert.deepStrictEqual(acts.map(a => a.details), [
          'Tarif: tanlanmagan → Selo 2',
          'Tarif: Selo 2 → Individual',
          'Tarif: Individual → olib tashlandi'
        ]);
      });
      await test('API: tarif o\'zgarmasa tarixga yangi yozuv tushmaydi', async () => {
        await api(token, 'PATCH', url, { tariff: 'selo1' });
        const before = await prisma.activityLog.count({ where: { dealId: deal.id, action: 'Tarif tanlandi' } });
        await api(token, 'PATCH', url, { tariff: 'selo1', notes: 'boshqa o\'zgarish' });
        assert.strictEqual(await prisma.activityLog.count({ where: { dealId: deal.id, action: 'Tarif tanlandi' } }), before);
      });
      await test('Tarix hisobotida tariflar kesimi', async () => {
        const won = await prisma.pipelineStage.create({ data: { tenantId: t1.id, name: 'Sotildi', isWon: true } });
        await prisma.deal.update({ where: { id: deal.id }, data: { stageId: won.id, tariff: 'selo1', paidAmount: 1500000 } });
        await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Lead', amount: 0, tariff: 'selo3' } });
        await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Lead 2', amount: 0 } });
        const { summary } = await require('../src/services/periodClose').__collect(t1.id, new Date());
        const byKey = Object.fromEntries(summary.tariffs.map(r => [r.tariff, r]));
        assert.strictEqual(byKey.selo1.won, 1);
        assert.strictEqual(byKey.selo1.wonAmount, 3000000);
        assert.strictEqual(byKey.selo1.paid, 1500000);
        assert.strictEqual(byKey.selo3.leads, 1);
        assert.strictEqual(byKey.null.label, 'Tanlanmagan');
        assert.ok(!('selo2' in byKey), 'sdelkasi yo\'q tarif ko\'rsatilmasligi kerak');
      });
    }
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...prisma.ALL_PERIODS } }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta tarif testi yiqildi`);
}

if (require.main === module) {
  runDealTariffTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDealTariffTests;
