/**
 * MIJOZLAR BAZASI SEGMENTLARI (src/services/clientSegments.js, GET /api/clients?with=summary):
 *  • xulosa: xarid soni/summasi, to'lanmagan qoldiq, kechikkan nasiya, mahsulotlar;
 *  • segmentlar: doimiy (2+), bir marta, qarzi bor, kechikkan, uzoq qaytmagan,
 *    jarayonda, rad etgan, sdelkasiz, yangi;
 *  • yetkazib berish voronkasidagi sdelka xarid sifatida ikki marta sanalmaydi;
 *  • valyutalar qo'shilmaydi; qo'lda kiritilgan qarz faqat clients.debt ruxsati bilan;
 *  • API: yopilgan oydagi xarid ham hisobga olinadi (ilgari "Sdelkasiz" chiqardi),
 *    operator faqat o'z mijozlarini ko'radi, oddiy ro'yxat (boshqa sahifalar) o'zgarmagan.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const segs = require('../src/services/clientSegments');

const PORT = 3117;
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = 86400000;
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

module.exports = async function runClientSegmentsTests() {
  console.log('\n' + '='.repeat(50));
  console.log('👥 MIJOZLAR BAZASI SEGMENTLARI');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  // ── Hisob mantig'i (bazasiz) ──
  const now = new Date('2026-12-07T10:00:00Z');
  const ago = (d) => new Date(now.getTime() - d * DAY);
  const WON = { isWon: true, isLost: false, pipelineId: 1 };
  const LOST = { isWon: false, isLost: true, pipelineId: 1 };
  const OPEN = { isWon: false, isLost: false, pipelineId: 1 };
  const opts = { deliveryIds: new Set([9]), today: '2026-12-07', now, canDebt: true };
  const old = { createdAt: ago(400) };

  await test('1. Uch xarid: doimiy, summa, qoldiq, mahsulotlar ko\'pi birinchi', async () => {
    const s = segs.summarize(old, [
      { stage: WON, amount: 5e6, paidAmount: 5e6, productName: 'Muzlatkich', closedAt: ago(10), createdAt: ago(12) },
      { stage: WON, amount: 3e6, paidAmount: 1e6, productName: 'Konditsioner', closedAt: ago(40), createdAt: ago(41) },
      { stage: WON, amount: 2e6, paidAmount: 2e6, productName: 'Muzlatkich', closedAt: ago(70), createdAt: ago(71) }
    ], opts);
    assert.strictEqual(s.won, 3);
    assert.deepStrictEqual(s.totals, [{ currency: 'UZS', bought: 10e6, paid: 8e6, remaining: 2e6, overdue: 0 }]);
    assert.deepStrictEqual(s.products.map(p => p.name + ':' + p.count), ['Muzlatkich:2', 'Konditsioner:1']);
    assert.strictEqual(s.daysSinceBuy, 10);
    assert.deepStrictEqual(s.segments, ['buyer', 'repeat', 'debt']);
  });

  await test('2. Yetkazish voronkasidagi nusxa xarid sifatida ikki marta sanalmaydi', async () => {
    const s = segs.summarize(old, [
      { stage: WON, amount: 4e6, paidAmount: 4e6, productName: 'TV', closedAt: ago(5), createdAt: ago(5) },
      { stage: { isWon: true, isLost: false, pipelineId: 9 }, amount: 4e6, paidAmount: 4e6, productName: 'TV', closedAt: ago(4), createdAt: ago(4) }
    ], opts);
    assert.strictEqual(s.won, 1);
    assert.strictEqual(s.deals, 1);
    assert.ok(s.segments.includes('once') && !s.segments.includes('repeat'));
  });

  await test('3. Nasiya muddati o\'tgan — kechikkan; 90+ kun xarid yo\'q — uzoq qaytmagan', async () => {
    const s = segs.summarize(old, [{
      stage: WON, amount: 6e6, paidAmount: 2e6, productName: 'Kir mashina', closedAt: ago(120), createdAt: ago(120),
      installments: [
        { dueDate: new Date('2026-09-01'), amount: 2e6, paidAmount: 2e6, paid: true },
        { dueDate: new Date('2026-10-01'), amount: 2e6, paidAmount: 0, paid: false },
        { dueDate: new Date('2027-01-01'), amount: 2e6, paidAmount: 0, paid: false }
      ]
    }], opts);
    assert.strictEqual(s.totals[0].overdue, 2e6);
    assert.ok(s.overdueDays > 60, 'kechikish kunlari: ' + s.overdueDays);
    for (const k of ['buyer', 'once', 'debt', 'overdue', 'sleeping']) assert.ok(s.segments.includes(k), k + ' yo\'q: ' + s.segments);
  });

  await test('4. Xaridsiz holatlar: jarayonda / rad etgan / sdelkasiz / yangi', async () => {
    assert.deepStrictEqual(segs.summarize(old, [{ stage: OPEN, createdAt: ago(3) }, { stage: LOST, createdAt: ago(9) }], opts).segments, ['inprogress']);
    assert.deepStrictEqual(segs.summarize(old, [{ stage: LOST, createdAt: ago(9) }, { status: 'lost', stage: null, createdAt: ago(8) }], opts).segments, ['lost']);
    assert.deepStrictEqual(segs.summarize(old, [], opts).segments, ['nodeal']);
    assert.deepStrictEqual(segs.summarize({ createdAt: ago(5) }, [], opts).segments, ['nodeal', 'new']);
    // status='won' (bosqichsiz eski sdelka) ham xarid
    assert.strictEqual(segs.summarize(old, [{ status: 'won', stage: null, amount: 1, paidAmount: 1, createdAt: ago(1) }], opts).won, 1);
  });

  await test('5. Valyutalar qo\'shilmaydi; qo\'lda qarz faqat ruxsat bilan', async () => {
    const deals = [
      { stage: WON, amount: 3e6, paidAmount: 3e6, currency: 'UZS', closedAt: ago(1), createdAt: ago(1) },
      { stage: WON, amount: 500, paidAmount: 200, currency: 'USD', closedAt: ago(2), createdAt: ago(2) }
    ];
    const s = segs.summarize({ createdAt: ago(400), debt: 700000 }, deals, opts);
    assert.deepStrictEqual(s.totals.map(t => t.currency + ':' + t.bought + ':' + t.remaining), ['UZS:3000000:0', 'USD:500:300']);
    assert.strictEqual(s.manualDebt, 700000);
    const s2 = segs.summarize({ createdAt: ago(400), debt: 700000 }, [deals[0]], { ...opts, canDebt: false });
    assert.strictEqual(s2.manualDebt, 0);
    assert.ok(!s2.segments.includes('debt'), 'ruxsatsiz qo\'lda qarz segmentga ta\'sir qilmaydi');
  });

  // ── API ──
  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const tenant = await prisma.tenant.create({ data: { name: 'Seg ' + stamp, slug: 'seg-' + stamp, plan: 'premium' } });
  const tenantId = tenant.id;
  let server;
  try {
    const mk = (n, role) => prisma.user.create({ data: { tenantId, role, email: `seg-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk('rahbar', 'admin');
    const op = await mk('operator', 'operator');
    const sales = await prisma.pipeline.create({ data: { tenantId, name: 'Sotuv', isDefault: true, kind: 'sales' } });
    const dlv = await prisma.pipeline.create({ data: { tenantId, name: 'Yetkazish', kind: 'delivery' } });
    const sNew = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: sales.id, name: 'Yangi', order: 0, isDefault: true } });
    const sWon = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: sales.id, name: 'Sotildi', order: 1, isWon: true, statusType: 'won' } });
    const dWon = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: dlv.id, name: 'Yetkazildi', order: 0, isWon: true, statusType: 'won' } });
    const period = await prisma.closedPeriod.create({ data: { tenantId, title: 'Oktabr', month: '2026-10', endDate: new Date('2026-10-31'), summary: '{}' } });

    const cOld = await prisma.client.create({ data: { tenantId, name: 'Oktabrda olgan', phone: '+998901230001', debt: 500000, createdAt: ago(90) } });
    const cOp = await prisma.client.create({ data: { tenantId, name: 'Operator mijozi', phone: '+998901230002', ownerId: op.id } });
    await prisma.client.create({ data: { tenantId, name: 'Bo\'sh mijoz', phone: '+998901230003' } });
    const deal = (data) => prisma.deal.create({ data: { tenantId, managerId: admin.id, ownerId: admin.id, ...data } });
    // Yopilgan oydagi xarid + uning yetkazish voronkasidagi nusxasi
    await deal({ clientId: cOld.id, productName: 'Muzlatkich', amount: 9e6, paidAmount: 6e6, status: 'won', stageId: sWon.id, pipelineId: sales.id, closedAt: new Date('2026-10-10'), closedPeriodId: period.id });
    await deal({ clientId: cOld.id, productName: 'Muzlatkich', amount: 9e6, paidAmount: 6e6, status: 'won', stageId: dWon.id, pipelineId: dlv.id, closedAt: new Date('2026-10-11'), closedPeriodId: period.id });
    await prisma.deal.create({ data: { tenantId, clientId: cOp.id, productName: 'TV', amount: 4e6, stageId: sNew.id, pipelineId: sales.id, managerId: op.id, ownerId: op.id } });

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const get = async (u, url) => {
      const r = await fetch(BASE + url, { headers: { Authorization: `Bearer ${sign(u)}` } });
      return { status: r.status, j: await r.json() };
    };

    await test('6. API: yopilgan oydagi xarid hisobda, yetkazish nusxasi sanalmagan', async () => {
      const { status, j } = await get(admin, '/api/clients?with=summary');
      assert.strictEqual(status, 200);
      assert.strictEqual(j.canDebt, true);
      assert.ok(Array.isArray(j.segments) && j.segments.some(s => s.key === 'repeat'));
      const c = j.clients.find(x => x.id === cOld.id);
      assert.ok(c, 'mijoz ro\'yxatda');
      assert.strictEqual(c.summary.won, 1, 'yetkazish nusxasi ikkinchi xarid emas');
      assert.strictEqual(c.summary.totals[0].bought, 9e6);
      assert.strictEqual(c.summary.totals[0].remaining, 3e6);
      assert.strictEqual(c.summary.manualDebt, 500000);
      assert.ok(c.summary.segments.includes('buyer') && c.summary.segments.includes('debt'), c.summary.segments.join(','));
      assert.ok(!('deals' in c) && !('debt' in c), 'xom sdelkalar va debt maydoni javobda yo\'q');
      const empty = j.clients.find(x => x.name === 'Bo\'sh mijoz');
      assert.ok(empty.summary.segments.includes('nodeal'));
    });

    await test('7. API: operator faqat o\'z mijozini ko\'radi, qo\'lda qarz yashirin', async () => {
      const { j } = await get(op, '/api/clients?with=summary');
      assert.deepStrictEqual(j.clients.map(c => c.id), [cOp.id]);
      assert.strictEqual(j.canDebt, false);
      assert.ok(j.clients[0].summary.segments.includes('inprogress'));
    });

    await test('8. API: oddiy ro\'yxat (sdelka/kanban tanlovi) avvalgidek massiv', async () => {
      const { status, j } = await get(admin, '/api/clients');
      assert.strictEqual(status, 200);
      assert.ok(Array.isArray(j), 'massiv');
      assert.strictEqual(j.length, 3);
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.closedPeriod.deleteMany({ where: w }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.auditLogRaw.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta mijoz segmentlari testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
