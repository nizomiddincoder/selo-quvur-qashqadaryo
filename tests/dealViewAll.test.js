/**
 * "BARCHA XODIMLARNING SDELKALARINI KO'RISH" (deals.view_all) testlari.
 *
 *  • qoida: admin — hammasi; ruxsat berilgan xodim — hammasi; qolganlar —
 *    o'ziniki, biriktirilmagan va o'ziga vazifa berilgani;
 *  • ruxsat faqat ANIQ berilganda: cheklovsiz menejerga avtomatik emas;
 *  • sdelkalar ro'yxati (kanban) va bitta sdelkani ochish shu qoidaga bo'ysunadi;
 *  • ruxsat sozlamalar orqali saqlanadi (katalogda bor), begona kalit saqlanmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { canViewAllDeals, canAccessDeal, dealOwnershipWhere } = require('../src/utils/dealAccess');
const permCatalog = require('../src/config/permissions');

const PORT = 3107;
const BASE = `http://127.0.0.1:${PORT}`;
const ALL = prisma.ALL_PERIODS;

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

async function runDealViewAllTests() {
  console.log('\n==================================================');
  console.log('👁️  RUNNING DEAL VIEW-ALL PERMISSION TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }
  const acc = (actions) => JSON.stringify({ sections: [], actions });

  await test('qoida: kim hammasini ko\'radi', async () => {
    assert.strictEqual(canViewAllDeals({ role: 'admin' }), true);
    assert.strictEqual(canViewAllDeals({ role: 'operator', allowedSections: acc(['deals.view_all']) }), true);
    assert.strictEqual(canViewAllDeals({ role: 'manager', allowedSections: acc(['deals.view_all', 'deals.edit']) }), true);
    assert.strictEqual(canViewAllDeals({ role: 'operator', allowedSections: acc(['deals.edit']) }), false);
    assert.strictEqual(canViewAllDeals({ role: 'manager', allowedSections: null }), false, 'cheklovsiz menejerga avtomatik berilmaydi');
    assert.strictEqual(canViewAllDeals({ role: 'operator', allowedSections: '{buzilgan' }), false);
    assert.strictEqual(canViewAllDeals(null), false);
    const viewer = { id: 7, role: 'operator', allowedSections: acc(['deals.view_all']) };
    assert.strictEqual(dealOwnershipWhere(viewer), null);
    assert.ok(dealOwnershipWhere({ id: 8, role: 'operator', allowedSections: acc([]) }));
    const foreign = { managerId: 99, ownerId: 99, tasks: [] };
    assert.strictEqual(canAccessDeal(foreign, 7, 'operator', viewer), true);
    assert.strictEqual(canAccessDeal(foreign, 7, 'operator'), false, 'xodim berilmasa eski qoida');
    assert.ok(permCatalog.allActionKeys().includes('deals.view_all'), 'sozlamalar katalogida bor');
  });

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'VA test ' + stamp, slug: 'va-test-' + stamp } });
  const tenantIds = [t1.id];
  let server = null;

  try {
    const mk = (n, role, allowedSections) => prisma.user.create({ data: { tenantId: t1.id, role, email: `va-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true, allowedSections } });
    const admin = await mk('Mirabbos', 'admin');
    const abdumalik = await mk('Abdumalik', 'operator', acc(['deals.edit']));
    const qodirxon = await mk('Qodirxon', 'operator', acc(['deals.edit']));
    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const st = await prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name: 'Qayta aloqa', order: 1 } });
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Mijoz', phone: '+998900000077' } });
    const deal = (managerId, name) => prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pl.id, stageId: st.id, clientId: client.id, productName: name, managerId } });
    const dAdmin = await deal(admin.id, 'Mirabbosniki');
    const dAbd = await deal(abdumalik.id, 'Abdumaliknikki');
    const dQod = await deal(qodirxon.id, 'Qodirxonniki');
    const dFree = await deal(null, 'Biriktirilmagan');

    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    server = await startServer();
    const list = async (u) => {
      const r = await fetch(BASE + '/api/deals?pipelineId=' + pl.id, { headers: { Authorization: `Bearer ${sign(u)}` } });
      const j = await r.json();
      return (Array.isArray(j) ? j : (j.deals || j.data || [])).map(d => d.id).sort((a, b) => a - b);
    };
    const one = async (u, id) => (await fetch(BASE + '/api/deals/' + id, { headers: { Authorization: `Bearer ${sign(u)}` } })).status;
    const ids = (...ds) => ds.map(d => d.id).sort((a, b) => a - b);

    await test('ruxsatsiz operator: faqat o\'ziniki va biriktirilmagan', async () => {
      assert.deepStrictEqual(await list(qodirxon), ids(dQod, dFree));
      assert.ok([403, 404].includes(await one(qodirxon, dAdmin.id)), 'begona sdelka ochilmaydi');
    });

    await test('admin ruxsat beradi (sozlamalar orqali) — operator hammasini ko\'radi', async () => {
      const r = await fetch(BASE + '/api/settings/permissions', {
        method: 'PATCH', headers: { Authorization: `Bearer ${sign(admin)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ users: { [qodirxon.id]: { sections: [], actions: ['deals.edit', 'deals.view_all', 'settings.hack'] } } })
      });
      assert.strictEqual(r.status, 200);
      const saved = JSON.parse((await prisma.user.findUnique({ where: { id: qodirxon.id } })).allowedSections);
      assert.deepStrictEqual(saved.actions, ['deals.edit', 'deals.view_all'], 'begona kalit saqlanmaydi');
      const q = await prisma.user.findUnique({ where: { id: qodirxon.id } });
      assert.deepStrictEqual(await list(q), ids(dAdmin, dAbd, dQod, dFree));
      assert.strictEqual(await one(q, dAdmin.id), 200);
      assert.strictEqual(await one(q, dAbd.id), 200);
    });

    await test('boshqa operatorning ko\'rish doirasi o\'zgarmaydi', async () => {
      assert.deepStrictEqual(await list(abdumalik), ids(dAbd, dFree));
      assert.ok([403, 404].includes(await one(abdumalik, dQod.id)), 'begona sdelka ochilmaydi');
    });

    await test('operator o\'z ruxsatini o\'zi bera olmaydi', async () => {
      const r = await fetch(BASE + '/api/settings/permissions', {
        method: 'PATCH', headers: { Authorization: `Bearer ${sign(abdumalik)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ users: { [abdumalik.id]: { actions: ['deals.view_all'] } } })
      });
      assert.strictEqual(r.status, 403);
      assert.deepStrictEqual(await list(abdumalik), ids(dAbd, dFree));
    });

    await test('ruxsat olib tashlansa — yana faqat o\'ziniki', async () => {
      await prisma.user.update({ where: { id: qodirxon.id }, data: { allowedSections: acc(['deals.edit']) } });
      const q = await prisma.user.findUnique({ where: { id: qodirxon.id } });
      assert.deepStrictEqual(await list(q), ids(dQod, dFree));
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta "barcha sdelkalar" testi yiqildi`);
}

if (require.main === module) {
  runDealViewAllTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDealViewAllTests;
