/**
 * KUNLIK HISOBOT testlari (Tahlil → "Kunlik hisobot").
 *
 *  • bosqichlar tongda (00:00) va kechqurun (kun oxiri): kundan KEYINGI
 *    o'zgarish kechki holatni buzmaydi; kun davomida kirdi/chiqdi;
 *  • yangi lid, ishlangan lid, zakaz, otkaz, qo'ng'iroq, izoh, vazifa;
 *  • har bir xodim: nechta lid bilan ishladi, nima qildi, ish vaqti;
 *    harakatsiz faol operator ham ro'yxatda;
 *  • mijozlar fikri: shu kungi izohlar va qo'ng'iroq AI xulosasi;
 *  • xodimning kun tarixi — vaqt bo'yicha;
 *  • sana tekshiruvi; API — faqat admin, tarifda yo'q bo'lsa 404.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { hasModule } = require('../src/config/edition');
const report = require('../src/services/dailyReport');

const PORT = 3106;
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

async function runDailyReportTests() {
  console.log('\n==================================================');
  console.log('📅 RUNNING DAILY REPORT (KUNLIK HISOBOT) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  await test('sana: bugun, o\'tgan kun, noto\'g\'ri va kelajak', async () => {
    const now = new Date(2026, 10, 17, 15, 30);
    const t = report.dayRange('', now);
    assert.strictEqual(t.date, '2026-11-17');
    assert.strictEqual(t.isToday, true);
    assert.strictEqual(t.until.getTime(), now.getTime(), 'bugun — hozirgacha');
    const p = report.dayRange('2026-11-10', now);
    assert.strictEqual(p.isToday, false);
    assert.strictEqual(p.until.getTime(), new Date(2026, 10, 10, 23, 59, 59, 999).getTime());
    assert.throws(() => report.dayRange('2026-11-18', now), /Kelajak/);
    assert.throws(() => report.dayRange('2026-02-31', now), /noto'g'ri/);
    assert.throws(() => report.dayRange('10.11.2026', now), /formati/);
  });

  const stamp = Date.now();
  // Trunk: tarif TENANT darajasida (Tenant.plan). Kunlik hisobot 'selo' tarifida.
  const PLAN = 'selo';
  const t1 = await prisma.tenant.create({ data: { name: 'DR test ' + stamp, slug: 'dr-test-' + stamp, plan: PLAN } });
  const NO_REPORT_PLAN = ['basic', 'pro', 'premium'].find(pl => !hasModule('dailyReport', pl));
  const t2 = NO_REPORT_PLAN ? await prisma.tenant.create({ data: { name: 'DR noreport ' + stamp, slug: 'dr-noreport-' + stamp, plan: NO_REPORT_PLAN } }) : null;
  const tenantIds = [t1.id, ...(t2 ? [t2.id] : [])];
  let server = null;

  try {
    const mkUser = (n, role, extra) => prisma.user.create({ data: { tenantId: t1.id, role, email: `dr-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true, ...extra } });
    const mirabbos = await mkUser('Mirabbos', 'admin');
    const abdumalik = await mkUser('Abdumalik', 'operator');
    const qodirxon = await mkUser('Qodirxon', 'operator');
    const bekzod = await mkUser('Bekzod', 'operator');            // lidi bor, lekin kun bo'yi harakatsiz
    await mkUser('Reklamachi', 'operator');                        // lid bilan umuman ishlamaydi — ro'yxatda chiqmaydi
    await mkUser('Eski xodim', 'operator', { isActive: false });  // nofaol — ro'yxatda chiqmaydi

    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const st = (name, order, extra) => prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name, order, ...extra } });
    const N = await st('Yangi', 1, { kind: 'new' });
    const P = await st('Peregavor', 2, { kind: 'negotiation' });
    const Q = await st('Qayta aloqa', 3, { kind: 'callback' });
    const W = await st('100% Zakaz', 4, { isWon: true, statusType: 'won', kind: 'won' });
    const L = await st('Otkaz', 5, { isLost: true, statusType: 'lost', kind: 'lost' });

    const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Mijoz', phone: '+998900000099' } });
    const deal = (name, stageId, createdAt) => prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pl.id, clientId: client.id, productName: name, stageId, createdAt } });
    // Hozirgi bosqichlar (17-noyabr holati)
    const d1 = await deal('d1', P.id, at(9, 12));
    const d2 = await deal('d2', W.id, at(9, 12));
    const d3 = await deal('d3', L.id, at(9, 12));
    const d4 = await deal('d4', P.id, at(9, 12));
    const d5 = await deal('d5', P.id, at(9, 12));
    const d6 = await deal('d6', Q.id, at(9, 12));
    const d7 = await deal('d7', N.id, at(10, 9, 30));    // 10-noyabr kelgan yangi lid
    // Bekzodning lidi boshqa voronkada — asosiy voronka sonlariga ta'sir qilmaydi
    const pl2 = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Zakazlar' } });
    const z2 = await prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl2.id, name: 'Yetkazildi', order: 1 } });
    await prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pl2.id, clientId: client.id, productName: 'Bekzodniki', stageId: z2.id, managerId: bekzod.id, createdAt: at(1, 12) } });
    const h = (dealId, from, to, by, changedAt) => prisma.dealStageHistory.create({ data: { tenantId: t1.id, dealId, fromStageId: from, toStageId: to, changedById: by, changedAt } });
    await h(d1.id, N.id, P.id, abdumalik.id, at(10, 10));
    await h(d2.id, N.id, Q.id, qodirxon.id, at(10, 11));
    await h(d2.id, Q.id, W.id, qodirxon.id, at(10, 16));
    await h(d3.id, N.id, L.id, abdumalik.id, at(10, 12));
    await h(d4.id, N.id, P.id, abdumalik.id, at(11, 9));   // kundan KEYIN — 10-noyabr kechqurun hali Yangi'da
    await h(d7.id, null, N.id, mirabbos.id, at(10, 9, 30));
    await prisma.activityLog.create({ data: { tenantId: t1.id, action: "Izoh qo'shildi", details: "Mijoz ertaga qo'ng'iroq qilishni so'radi", dealId: d6.id, userId: qodirxon.id, createdAt: at(10, 14) } });
    await prisma.activityLog.create({ data: { tenantId: t1.id, action: "Izoh qo'shildi", details: 'Kechagi izoh', dealId: d1.id, userId: abdumalik.id, createdAt: at(9, 18) } });
    await prisma.callLog.create({ data: { tenantId: t1.id, type: 'outgoing', fromNumber: '101', toNumber: '+998900000099', status: 'answered', duration: 125, managerId: abdumalik.id, dealId: d1.id, aiCustomerSummary: 'Narx qimmat dedi, chegirma so\'radi', aiSentiment: 'negative', createdAt: at(10, 9, 50) } });
    await prisma.callLog.create({ data: { tenantId: t1.id, type: 'outgoing', fromNumber: '102', toNumber: '+998900000099', status: 'missed', duration: 0, managerId: qodirxon.id, dealId: d6.id, createdAt: at(10, 13) } });
    await prisma.task.create({ data: { tenantId: t1.id, title: 'Qayta qo\'ng\'iroq', result: 'Gaplashildi', completed: true, status: 'completed', completedAt: at(10, 15), assignedToId: qodirxon.id, dealId: d6.id, createdAt: at(9, 12) } });

    const now = new Date(2026, 10, 17, 12);
    const r = await report.build(t1.id, { date: '2026-11-10', now });
    const S = Object.fromEntries(r.stages.map(s => [s.name, s]));

    await test('bosqichlar: tongda va kechqurun (kundan keyingi o\'zgarish hisobga olinmaydi)', async () => {
      assert.deepStrictEqual(r.stages.map(s => s.name), ['Yangi', 'Peregavor', 'Qayta aloqa', '100% Zakaz', 'Otkaz']);
      assert.deepStrictEqual(r.stages.map(s => s.morning), [4, 1, 1, 0, 0]);
      assert.deepStrictEqual(r.stages.map(s => s.evening), [2, 2, 1, 1, 1]);
      assert.strictEqual(r.totals.morning, 6);
      assert.strictEqual(r.totals.evening, 7);
    });

    await test('bosqichlar: kun davomida kirdi / chiqdi', async () => {
      assert.deepStrictEqual([S['Yangi'].in, S['Yangi'].out], [1, 3]);
      assert.deepStrictEqual([S['Peregavor'].in, S['Peregavor'].out], [1, 0]);
      assert.deepStrictEqual([S['Qayta aloqa'].in, S['Qayta aloqa'].out], [1, 1]);
      assert.deepStrictEqual([S['100% Zakaz'].in, S['Otkaz'].in], [1, 1]);
    });

    await test('kun yakuni: yangi lid, ishlangan lid, zakaz, otkaz, qo\'ng\'iroq, izoh, vazifa', async () => {
      assert.deepStrictEqual(r.totals, {
        newLeads: 1, workedLeads: 5, stageChanges: 4, calls: 2, callsAnswered: 1,
        comments: 1, tasks: 1, won: 1, lost: 1, morning: 6, evening: 7
      });
    });

    await test('xodimlar: kim nechta lid bilan ishladi va nima qildi', async () => {
      const O = Object.fromEntries(r.operators.map(o => [o.name, o]));
      assert.deepStrictEqual(
        [O.Abdumalik.workedLeads, O.Abdumalik.stageChanges, O.Abdumalik.calls, O.Abdumalik.callsAnswered, O.Abdumalik.callMinutes, O.Abdumalik.comments, O.Abdumalik.lost, O.Abdumalik.won],
        [2, 2, 1, 1, 2, 0, 1, 0]
      );
      assert.deepStrictEqual(
        [O.Qodirxon.workedLeads, O.Qodirxon.stageChanges, O.Qodirxon.calls, O.Qodirxon.callsAnswered, O.Qodirxon.comments, O.Qodirxon.tasks, O.Qodirxon.won],
        [2, 2, 1, 0, 1, 1, 1]
      );
      assert.strictEqual(O.Mirabbos.workedLeads, 1, 'admin yangi lid kiritdi');
      assert.strictEqual(O.Abdumalik.firstAt.getTime(), at(10, 9, 50).getTime());
      assert.strictEqual(O.Abdumalik.lastAt.getTime(), at(10, 12).getTime());
      assert.strictEqual(O.Qodirxon.lastAt.getTime(), at(10, 16).getTime());
      assert.ok(O.Bekzod && O.Bekzod.actions === 0 && O.Bekzod.firstAt === null, 'harakatsiz faol operator ham ko\'rinadi');
      assert.ok(!O['Eski xodim'], 'nofaol xodim chiqmaydi');
      assert.ok(!O['Reklamachi'], 'lid bilan ishlamaydigan akkaunt "faollik yo\'q" deb chiqmaydi');
      const names = r.operators.map(o => o.name);
      assert.strictEqual(names[names.length - 1], 'Mirabbos', 'administrator ko\'rinadi, lekin asosiy emas — oxirida');
      assert.strictEqual(names[names.length - 2], 'Bekzod', 'operatorlardan eng faollari tepada');
    });

    await test('mijozlar fikri: shu kungi izoh va qo\'ng\'iroq xulosasi (eng yangisi tepada)', async () => {
      assert.strictEqual(r.feedback.length, 2);
      const [c, call] = r.feedback;
      assert.strictEqual(c.kind, 'comment');
      assert.strictEqual(c.user, 'Qodirxon');
      assert.strictEqual(c.dealId, d6.id);
      assert.strictEqual(c.stage, 'Qayta aloqa');
      assert.ok(/ertaga/.test(c.text));
      assert.strictEqual(call.kind, 'call');
      assert.strictEqual(call.sentiment, 'negative');
      assert.strictEqual(call.user, 'Abdumalik');
    });

    await test('mijozlar holati: har bir ishlangan mijoz — bosqich tong→kech, oxirgi izoh, kim', async () => {
      const C = Object.fromEntries(r.clients.map(c => [c.dealId, c]));
      assert.deepStrictEqual(Object.keys(C).map(Number).sort((a, b) => a - b), [d1.id, d2.id, d3.id, d6.id, d7.id].sort((a, b) => a - b));
      assert.deepStrictEqual([C[d2.id].from.name, C[d2.id].to.name, C[d2.id].to.outcome], ['Yangi', '100% Zakaz', 'won']);
      assert.deepStrictEqual([C[d3.id].to.name, C[d3.id].to.outcome], ['Otkaz', 'lost']);
      assert.deepStrictEqual([C[d6.id].from.name, C[d6.id].to.name], ['Qayta aloqa', 'Qayta aloqa'], 'bosqich o\'zgarmagan');
      assert.strictEqual(C[d6.id].noteSrc, 'comment', 'operator izohi qo\'ng\'iroq va vazifadan ustun');
      assert.ok(/ertaga/.test(C[d6.id].note));
      assert.strictEqual(C[d6.id].user, 'Qodirxon');
      assert.strictEqual(C[d6.id].lastAt.getTime(), at(10, 15).getTime(), 'oxirgi harakat — vazifa 15:00');
      assert.deepStrictEqual([C[d1.id].noteSrc, C[d1.id].sentiment], ['call', 'negative'], 'izoh bo\'lmasa — qo\'ng\'iroq xulosasi');
      assert.strictEqual(C[d7.id].isNew, true);
      assert.strictEqual(C[d7.id].from, null);
      assert.strictEqual(C[d7.id].to.name, 'Yangi');
      assert.strictEqual(r.clients[0].dealId, d2.id, 'eng so\'nggi harakat tepada (16:00)');
    });

    await test('xodimning kun tarixi — vaqt bo\'yicha har bir harakat', async () => {
      const tl = await report.timeline(t1.id, { date: '2026-11-10', userId: qodirxon.id, now });
      assert.strictEqual(tl.user.name, 'Qodirxon');
      assert.deepStrictEqual(tl.events.map(e => e.kind), ['stage', 'call', 'comment', 'task', 'stage']);
      assert.strictEqual(tl.events[0].text, 'Yangi → Qayta aloqa');
      assert.strictEqual(tl.events[4].text, 'Qayta aloqa → 100% Zakaz');
      assert.ok(/javob yo'q/.test(tl.events[1].text));
      await assert.rejects(() => report.timeline(t1.id, { date: '2026-11-10', userId: 999999999, now }), /topilmadi/);
    });

    await test('yopilgan oy (Tarix) sdelkalari ham o\'tgan kun holatida sanaladi', async () => {
      await prisma.deal.update({ where: { id: d3.id }, data: { closedPeriodId: 999999 } });
      const again = await report.build(t1.id, { date: '2026-11-10', now });
      assert.deepStrictEqual(again.stages.map(s => s.evening), [2, 2, 1, 1, 1]);
      await prisma.deal.update({ where: { id: d3.id }, data: { closedPeriodId: null } });
    });

    // ── API ──
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    server = await startServer();
    const get = (u, q) => fetch(BASE + '/api/dashboard/daily-report' + q, { headers: { Authorization: `Bearer ${sign(u)}` } });

    if (t2) {
      await test(`tarif tenantdan: '${NO_REPORT_PLAN}' korxona admini — 404`, async () => {
        const admin2 = await prisma.user.create({ data: { tenantId: t2.id, role: 'admin', email: `dr-noreport-${stamp}@test.local`, fullName: 'Boshqa admin', password: 'x', isActive: true } });
        assert.strictEqual((await get(admin2, '?date=2026-11-10')).status, 404);
      });
    }
    if (!hasModule('dailyReport', PLAN)) {
      await test('tarifda kunlik hisobot yo\'q — 404', async () => {
        assert.strictEqual((await get(mirabbos, '?date=2026-11-10')).status, 404);
      });
    } else {
      await test('API: admin — hisobot; operator — 403; kelajak sana — 400', async () => {
        const ok = await get(mirabbos, '?date=2026-11-10');
        assert.strictEqual(ok.status, 200);
        const j = await ok.json();
        assert.deepStrictEqual(j.stages.map(s => s.evening), [2, 2, 1, 1, 1]);
        assert.strictEqual(j.pipelineId, pl.id);
        assert.strictEqual((await get(qodirxon, '?date=2026-11-10')).status, 403);
        assert.strictEqual((await get(mirabbos, '?date=2099-01-01')).status, 400);
        const tl = await fetch(BASE + `/api/dashboard/daily-report/timeline?date=2026-11-10&userId=${abdumalik.id}`, { headers: { Authorization: `Bearer ${sign(mirabbos)}` } });
        assert.strictEqual(tl.status, 200);
        // Abdumalik: qo'ng'iroq 09:50, bosqich 10:00 va 12:00 (kechagi izoh — kirmaydi)
        assert.deepStrictEqual((await tl.json()).events.map(e => e.kind), ['call', 'stage', 'stage']);
      });
    }
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.task.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.callLog.deleteMany({ where: w }).catch(() => {});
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
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta kunlik hisobot testi yiqildi`);
}

if (require.main === module) {
  runDailyReportTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDailyReportTests;
