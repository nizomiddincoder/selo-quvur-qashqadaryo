/**
 * OPERATORLAR BO'YICHA KUNLIK LEADLAR testlari (Tahlil → src/services/operatorDailyService.js).
 *
 *  • bugun berilgan + kun bo'yi ishlangan + kechadan qolgan ochiq leadlar — bir lead bir marta;
 *  • lead egasi: operator nomidagi bosqich ("кодирхон" = Qodirxon), bo'lmasa menejer;
 *  • rahbarning lidni operator bosqichiga o'tkazishi — taqsimlash, ish emas;
 *  • oldin yopilgan sdelkaga bugun izoh — bugungi zakaz/otkaz emas;
 *  • zakaz/otkaz faqat bosqich bayroqlaridan ("90% Zakaz" nomi zakaz emas);
 *  • o'tgan kun — o'sha kun oxiridagi bosqich bo'yicha; Tarixga o'tgan lid qoldiq emas;
 *  • boshqa kompaniya aralashmaydi; API — faqat admin/menejer.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const svc = require('../src/services/operatorDailyService');

const PORT = 3173;
const BASE = `http://127.0.0.1:${PORT}`;
const ALL = prisma.ALL_PERIODS;
const TZ = 5 * 3600e3;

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

async function runOperatorDailyTests() {
  console.log('\n==================================================');
  console.log('👥 RUNNING OPERATOR DAILY LEADS TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Sof funksiyalar ──
  await test('ism: kirill/lotin, q/k, x/h bir xil — "кодирхон" = "Qodirxon"', async () => {
    assert.strictEqual(svc.normName('кодирхон'), svc.normName('Qodirxon'));
    assert.strictEqual(svc.normName('абдумалик'), svc.normName('Abdumalik'));
    assert.strictEqual(svc.normName("G'ulom"), svc.normName('ғулом'));
    const m = svc.mapOperatorStages(
      [{ id: 1, name: 'кодирхон' }, { id: 2, name: 'Ali' }, { id: 3, name: 'Yangi' }],
      [{ id: 10, fullName: 'Qodirxon Karimov' }, { id: 11, fullName: 'Ali Valiyev' }, { id: 12, fullName: 'Ali Sobirov' }]
    );
    assert.strictEqual(m.get(1), 10);
    assert.strictEqual(m.has(2), false, 'ikki xodimga mos — hech kimniki emas');
    assert.strictEqual(m.has(3), false);
  });

  await test('operator bosqichi: tizim bosqichi emas; "Abdumalik leadlari"; bir xil ism — kim ishlagan', async () => {
    const users = [{ id: 1, fullName: 'Abdumalik', role: 'admin' }, { id: 2, fullName: 'Abdumalik Sobirov', role: 'admin' }, { id: 3, fullName: 'Ali', role: 'operator' }];
    const stages = [{ id: 10, name: 'абдумалик' }, { id: 11, name: 'Abdumalik leadlari' }, { id: 12, name: 'Ali', kind: 'no_answer' }, { id: 13, name: 'Ali', isWon: true }];
    let m = svc.mapOperatorStages(stages, users);
    assert.strictEqual(m.get(10), 1, "to'liq ism ismdan ustun");
    assert.strictEqual(m.has(11), false, 'ikkalasiga teng mos — noaniq');
    assert.strictEqual(m.has(12) || m.has(13), false, 'tizim/zakaz bosqichi operator bosqichi emas');
    m = svc.mapOperatorStages(stages, users, new Map([[11, new Map([[2, 5], [1, 1]])]]));
    assert.strictEqual(m.get(11), 2, 'shu bosqichdan ko\'proq lid olib ishlagan xodim');
  });

  await test('toifa faqat bosqich bayroqlaridan: "90% Zakaz" — jarayonda', async () => {
    assert.strictEqual(svc.categoryOf({ name: '90% Zakaz', statusType: 'in_progress' }), 'progress');
    assert.strictEqual(svc.categoryOf({ name: 'X', isWon: true }), 'won');
    assert.strictEqual(svc.categoryOf({ name: 'X', statusType: 'lost' }), 'lost');
    assert.strictEqual(svc.categoryOf({ name: 'Yangi' }, { isNewStage: true }), 'new');
    assert.strictEqual(svc.categoryOf({ name: 'Yangi' }, { status: 'lost', isNewStage: true }), 'lost');
  });

  await test('davr: Toshkent yarim tuni; noto\'g\'ri sana — bugun', async () => {
    const now = new Date('2026-12-02T20:30:00Z'); // Toshkentda 3-dekabr 01:30
    const t = svc.resolveRange({ filter: 'today' }, now);
    assert.strictEqual(t.startKey, '2026-12-03');
    assert.strictEqual(t.start.toISOString(), '2026-12-02T19:00:00.000Z');
    assert.strictEqual(svc.resolveRange({ filter: 'yesterday' }, now).startKey, '2026-12-02');
    assert.strictEqual(svc.resolveRange({ filter: 'month' }, now).startKey, '2026-12-01');
    assert.strictEqual(svc.resolveRange({ filter: 'week' }, now).startKey, '2026-11-27');
    const r = svc.resolveRange({ filter: 'range', startDate: '2026-11-30', endDate: '2026-11-02' }, now);
    assert.deepStrictEqual([r.startKey, r.endKey], ['2026-11-02', '2026-11-30']);
    assert.strictEqual(svc.resolveRange({ filter: 'range', startDate: '2026-02-31', endDate: 'x' }, now).startKey, '2026-12-03');
    assert.strictEqual(svc.resolveRange({ filter: '<script>' }, now).filter, 'today');
  });

  // ── Baza ──
  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'OD test ' + stamp, slug: 'od-test-' + stamp } });
  const t2 = await prisma.tenant.create({ data: { name: 'OD test2 ' + stamp, slug: 'od-test2-' + stamp } });
  let server = null;
  try {
    const todayKey = new Date(Date.now() + TZ).toISOString().slice(0, 10);
    const T = (h) => new Date(Date.parse(todayKey + 'T00:00:00Z') - TZ + h * 3600e3); // bugun, Toshkent soati
    const NOW = T(15);
    const mk = (n, role) => prisma.user.create({ data: { tenantId: t1.id, role, email: `od-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk('Administrator', 'admin');
    await mk('Reklamachi', 'manager');
    const qod = await mk('Qodirxon', 'operator');
    const abd = await mk('Abdumalik', 'operator');
    const bek = await mk('Bekzod', 'operator');
    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const st = async (name, order, extra = {}) => prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name, order, ...extra } });
    const Y = await st('Yangi', 1, { kind: 'new' });
    const QS = await st('кодирхон', 2);
    const AS = await st('абдумалик', 3);
    const NA = await st("Ko'tarmadi", 4, { kind: 'no_answer', statusType: 'in_progress' });
    const Z90 = await st('90% Zakaz', 5, { statusType: 'in_progress' });
    const W = await st('100% Zakaz', 6, { isWon: true, statusType: 'won' });
    const L = await st('Otkaz', 7, { isLost: true, statusType: 'lost' });
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Mijoz', phone: '+998900000077' } });
    const deal = (name, stageId, managerId, createdAt, extra = {}) => prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pl.id, clientId: client.id, productName: name, stageId, managerId, createdAt, ...extra } });
    const move = (d, from, to, by, at) => prisma.dealStageHistory.create({ data: { tenantId: t1.id, dealId: d.id, fromStageId: from.id, toStageId: to.id, changedById: by ? by.id : null, changedAt: at } });

    // d1: bugun keldi, rahbar Qodirxonga taqsimladi (ish emas) — Qodirxon: berilgan, taqsimlandi
    const d1 = await deal('d1', QS.id, admin.id, T(9));
    await move(d1, Y, QS, admin, T(9.5));
    await prisma.activityLog.create({ data: { tenantId: t1.id, dealId: d1.id, userId: admin.id, action: "Bosqich o'zgartirildi", createdAt: T(9.5) } });
    // d2: 3 kun oldin keldi, Qodirxon bosqichida tegilmay turibdi — qoldiq
    const d2 = await deal('d2', QS.id, admin.id, T(-62));
    // d3: 3 kun oldin keldi; bugun Qodirxon "Ko'tarmadi"ga o'tkazdi — ishlangan, jarayonda
    const d3 = await deal('d3', NA.id, admin.id, T(-62));
    await move(d3, QS, NA, qod, T(11));
    // d4: Abdumalik bugun otkaz qildi (kecha Ko'tarmadi'da edi)
    const d4 = await deal('d4', L.id, abd.id, T(-62), { status: 'lost' });
    await move(d4, NA, L, abd, T(12));
    // d5: 5 kun oldin sotilgan; bugun faqat izoh — bugungi zakaz emas
    const d5 = await deal('d5', W.id, abd.id, T(-230), { status: 'won' });
    await move(d5, AS, W, abd, T(-110));
    await prisma.activityLog.create({ data: { tenantId: t1.id, dealId: d5.id, userId: abd.id, action: "Izoh qo'shildi", createdAt: T(13) } });
    // d6: "90% Zakaz" nomli bosqichda, tegilmagan — qoldiq, jarayonda (zakaz emas)
    await deal('d6', Z90.id, abd.id, T(-62));
    // d7: Tarixga o'tgan (oy yopilgan) — qoldiq emas
    await deal('d7', QS.id, admin.id, T(-62), { closedPeriodId: 999999 });
    // d8: ancha oldin otkaz bo'lgan, tegilmagan — qoldiq emas
    await deal('d8', L.id, abd.id, T(-200), { status: 'lost' });
    // boshqa kompaniya — aralashmaydi
    const u2 = await prisma.user.create({ data: { tenantId: t2.id, role: 'operator', email: `od-x-${stamp}@test.local`, fullName: 'Qodirxon', password: 'x', isActive: true } });
    await prisma.deal.create({ data: { tenantId: t2.id, productName: 'begona', managerId: u2.id, createdAt: T(9) } });

    const r = await svc.computeOperatorDaily(t1.id, { filter: 'today' }, { now: NOW });
    const O = Object.fromEntries(r.operators.map(o => [o.name, o]));

    await test('bugun: berilgan + ishlangan + kechadan qolgan — Qodirxon', async () => {
      const q = O.Qodirxon;
      assert.deepStrictEqual(q.cat, { new: 2, progress: 1, won: 0, lost: 0 });
      assert.deepStrictEqual([q.total, q.assigned, q.touched, q.carried], [3, 1, 1, 1]);
      const kinds = Object.fromEntries(q.leadLogs.map(l => [l.title, l.kind]));
      assert.deepStrictEqual(kinds, { d1: 'assigned', d2: 'carried', d3: 'worked' });
      assert.deepStrictEqual(q.progressBy.map(p => [p.name, p.count]), [["Ko'tarmadi", 1]]);
    });

    await test('otkaz bugun; oldin sotilgan + bugun izoh — zakaz emas; "90% Zakaz" — jarayonda', async () => {
      const a = O.Abdumalik;
      assert.deepStrictEqual(a.cat, { new: 0, progress: 1, won: 0, lost: 1 });
      assert.ok(!a.leadLogs.some(l => l.title === 'd5'));
      assert.ok(!a.leadLogs.some(l => l.title === 'd8'), 'eski otkaz qoldiq emas');
    });

    await test('taqsimlash rahbarning ishi emas; operator 0 bo\'lsa ham ro\'yxatda; rahbar va reklamachi yo\'q', async () => {
      assert.ok(!O.Reklamachi, 'lead bilan ishlamaydigan menejer ko\'rinmaydi');
      assert.ok(!O.Administrator, 'admin ro\'yxatda: ' + JSON.stringify(O.Administrator && O.Administrator.leadLogs));
      assert.ok(O.Bekzod && O.Bekzod.total === 0);
      assert.ok(!r.operators.some(o => o.leadLogs.some(l => l.title === 'd7')), 'Tarixga o\'tgan lid qoldiq emas');
      assert.deepStrictEqual([r.totals.total, r.totals.newLeads, r.totals.cat.lost], [5, 1, 1]);
    });

    await test('kecha: o\'sha kun oxiridagi bosqich bo\'yicha, bugungi harakat ta\'sir qilmaydi', async () => {
      const y = await svc.computeOperatorDaily(t1.id, { filter: 'yesterday' }, { now: NOW });
      const Y2 = Object.fromEntries(y.operators.map(o => [o.name, o]));
      assert.strictEqual(y.isPast, true);
      assert.deepStrictEqual(Y2.Qodirxon.cat, { new: 2, progress: 0, won: 0, lost: 0 }, 'd2 va d3 kecha Qodirxon bosqichida edi');
      assert.deepStrictEqual(Y2.Abdumalik.cat, { new: 0, progress: 2, won: 0, lost: 0 }, 'd4 kecha Ko\'tarmadi, d6 — 90%');
      assert.ok(!Y2.Qodirxon.leadLogs.some(l => l.title === 'd1'), 'bugun kelgan lid kechaga kirmaydi');
    });

    await test('rahbar ishlasa ham jadvalda yo\'q — ochiq leadi "biriktirilmagan"; o\'z bosqichi bor admin — operator', async () => {
      const d9 = await deal('d9', NA.id, admin.id, T(-62));
      await move(d9, Y, NA, admin, T(14));
      const r2 = await svc.computeOperatorDaily(t1.id, { filter: 'today' }, { now: NOW });
      assert.ok(!r2.operators.some(o => o.name === 'Administrator'));
      assert.strictEqual(r2.totals.unassigned, 1);
      // Abdumalik admin bo'lsa ham — o'z nomidagi bosqichi bor, demak operator
      await prisma.user.update({ where: { id: abd.id }, data: { role: 'admin' } });
      await deal('d10', AS.id, admin.id, T(-62));
      const r3 = await svc.computeOperatorDaily(t1.id, { filter: 'today' }, { now: NOW });
      const a = r3.operators.find(o => o.name === 'Abdumalik');
      assert.ok(a, 'admin roli, lekin operator bosqichi bor');
      assert.strictEqual(a.role, 'Operator');
      assert.strictEqual(a.cat.new, 1, 'o\'z bosqichida turgan lid — taqsimlandi');
      assert.strictEqual(a.isAdmin, false);
      await prisma.user.update({ where: { id: abd.id }, data: { role: 'operator' } });
    });

    await test('boshqa kompaniya aralashmaydi', async () => {
      const r3 = await svc.computeOperatorDaily(t2.id, { filter: 'today' }, { now: NOW });
      assert.deepStrictEqual(r3.operators.map(o => [o.name, o.total]), [['Qodirxon', 1]]);
      assert.ok(!r.operators.some(o => o.leadLogs.some(l => l.title === 'begona')));
    });

    // ── API ──
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    server = await startServer();
    const get = (u, q) => fetch(BASE + '/api/dashboard/operator-workload' + q, { headers: { Authorization: `Bearer ${sign(u)}` } });
    await test('API: admin ko\'radi, operator — 403', async () => {
      const ok = await get(admin, '?filter=today');
      assert.strictEqual(ok.status, 200);
      const body = await ok.json();
      assert.ok(Array.isArray(body.operators) && body.totals);
      assert.strictEqual((await get(qod, '?filter=today')).status, 403);
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: [t1.id, t2.id] } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: [t1.id, t2.id] } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta operator lead testi yiqildi`);
}

if (require.main === module) {
  runOperatorDailyTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runOperatorDailyTests;
