/**
 * LID SIGNALLARI testlari — javob taymeri va "Ko'tarmadi" hisoblagichi.
 *
 *  • sozlama: chegaralar tekshiriladi (qizil > yashil, limit 1..50);
 *  • vaqt Toshkent (UTC+5) bo'yicha; keyingi qo'ng'iroq majburiy, o'tgan
 *    vaqt va noto'g'ri sana rad etiladi;
 *  • "Ko'tarmadi"ga har o'tishda jami/ketma-ket +1, vazifa yaratiladi,
 *    tarixga yoziladi; "Yangi"ga qaytish ketma-ketni saqlaydi,
 *    gaplashilgan bosqich ketma-ketni 0 ga qaytaradi, jami qoladi;
 *  • bir xil natija har yo'lda: kanban/kartochka (/stage), umumiy tahrir
 *    (PATCH /:id), ommaviy amal, vazifa orqali;
 *  • ikki marta bosish va PARALLEL so'rovlar ikki marta sanamaydi;
 *  • limitga yetganda: bildirishnoma (operator + rahbar), avtomatik otkaz YO'Q;
 *  • birinchi javob bir marta yoziladi (bosqich / qo'ng'iroq / xabar);
 *  • eski lidlar bosqichlar tarixidan bir marta to'ldiriladi;
 *  • modul yo'q tarifda — hech narsa talab qilinmaydi, sanalmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const signals = require('../src/services/dealSignals');
const cfgMod = require('../src/config/dealSignals');

const PORT = 3103;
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

// Toshkent vaqti bo'yicha N soatdan keyingi sana/vaqt
function tashkentIn(hours) {
  const d = new Date(Date.now() + hours * 3600000 + 5 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

async function runDealSignalsTests() {
  console.log('\n==================================================');
  console.log('⏱️  RUNNING DEAL SIGNALS (TIMER + KO\'TARMADI) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Bazasiz mantiq ──
  await test('sozlama: standart 10/30 daq va limit 3; buzilgan JSON — standart', async () => {
    assert.deepStrictEqual(cfgMod.oqi(null), { timer: { greenMin: 10, redMin: 30 }, noAnswer: { limit: 3 } });
    assert.deepStrictEqual(cfgMod.oqi('{buzilgan'), cfgMod.standart());
    assert.strictEqual(cfgMod.oqi({ timer: { greenMin: 20, redMin: 5 } }).timer.redMin, 21, 'qizil har doim yashildan katta');
    assert.ok(cfgMod.tekshir({ timer: { greenMin: 30, redMin: 30 }, noAnswer: { limit: 3 } }).error);
    assert.ok(cfgMod.tekshir({ timer: { greenMin: 5, redMin: 15 }, noAnswer: { limit: 0 } }).error);
    assert.deepStrictEqual(cfgMod.tekshir({ timer: { greenMin: 5, redMin: 15 }, noAnswer: { limit: 4 } }).config, { timer: { greenMin: 5, redMin: 15 }, noAnswer: { limit: 4 } });
  });
  await test('vaqt: Toshkent (UTC+5); keyingi qo\'ng\'iroq majburiy, o\'tgan/noto\'g\'ri rad etiladi', async () => {
    assert.strictEqual(signals.tashkentToDate('2026-10-20', '15:30').toISOString(), '2026-10-20T10:30:00.000Z');
    assert.strictEqual(signals.tashkentToDate('2026-02-31', '10:00'), null);
    assert.strictEqual(signals.tashkentToDate('2026-10-20', '25:00'), null);
    assert.throws(() => signals.parseNextCall(null), e => e.needNextCall === true);
    assert.throws(() => signals.parseNextCall(tashkentIn(-2)), /o'tib ketgan/);
    const ok = signals.parseNextCall({ ...tashkentIn(2), note: 'izoh <b>' });
    assert.ok(ok.at > new Date());
    assert.ok(!ok.note.includes('<'));
  });

  if (!signals.enabled()) {
    await test('tarifda modul yo\'q — keyingi qo\'ng\'iroq talab qilinmaydi, sanalmaydi', async () => {
      assert.strictEqual(signals.needsNextCall({ id: 1, kind: 'new' }, { id: 2, kind: 'no_answer' }), false);
      const r = await signals.applyStageChange(prisma, { tenantId: 1, dealId: -1, fromStage: null, toStage: { id: 2, kind: 'no_answer' } });
      assert.strictEqual(r.counted, false);
    });
    console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
    if (failed > 0) throw new Error(`${failed} ta lid signallari testi yiqildi`);
    return;
  }

  // ── Baza bilan ──
  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'DS test ' + stamp, slug: 'ds-test-' + stamp } });
  const tenantIds = [t1.id];
  let server = null;
  const ALL = prisma.ALL_PERIODS;

  try {
    const admin = await prisma.user.create({ data: { tenantId: t1.id, role: 'admin', email: `ds-a-${stamp}@test.local`, fullName: 'DS admin', password: 'x', isActive: true } });
    const op = await prisma.user.create({ data: { tenantId: t1.id, role: 'operator', email: `ds-o-${stamp}@test.local`, fullName: 'DS op', password: 'x', isActive: true, allowedSections: JSON.stringify({ sections: ['tasks'], actions: ['deals.change_stage', 'deals.edit', 'tasks.create', 'tasks.edit'] }) } });
    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const st = (name, kind, order, x) => prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name, kind, order, ...x } });
    const sNew = await st('Yangi', 'new', 1);
    const sNo = await st("Ko'tarmadi", 'no_answer', 2);
    const sTalk = await st('Peregavor', 'negotiation', 3);
    const sLost = await st('Otkaz', 'lost', 9, { isLost: true, statusType: 'lost' });
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Ali', phone: '+99890' + String(stamp).slice(-7) } });
    const mk = (extra) => prisma.deal.create({ data: { tenantId: t1.id, productName: 'Lid', pipelineId: pl.id, stageId: sNew.id, clientId: client.id, managerId: op.id, ...extra } });
    const get = (id) => prisma.deal.findUnique({ where: { id } });

    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const tA = sign(admin), tO = sign(op);
    server = await startServer();
    // Server fon rejimida bazani tayyorlaydi (sekvensiyalarni moslash va h.k.) —
    // u tugamasdan yozuv yuborilsa, ID sekvensiyasi bilan to'qnashuv bo'lishi mumkin
    await new Promise(r => setTimeout(r, 4000));

    const d1 = await mk();
    const stage = (id, body, tok = tO) => api(tok, 'PATCH', `/api/deals/${id}/stage`, body);

    await test('kanban: keyingi qo\'ng\'iroqsiz "Ko\'tarmadi" → 400 needNextCall, bosqich o\'zgarmaydi', async () => {
      const r = await stage(d1.id, { stageId: sNo.id });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(r.json.needNextCall, true);
      assert.strictEqual((await get(d1.id)).stageId, sNew.id);
      const past = await stage(d1.id, { stageId: sNo.id, nextCall: tashkentIn(-3) });
      assert.strictEqual(past.status, 400);
    });

    await test('1-urinish: jami/ketma-ket 1, vazifa (Toshkent vaqti), tarix, birinchi javob', async () => {
      const nc = tashkentIn(3);
      const r = await stage(d1.id, { stageId: sNo.id, nextCall: { ...nc, note: 'kechqurun' } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.json));
      assert.strictEqual(r.json.noAnswerTotal, 1, 'javobda yangi hisoblagich');
      const d = await get(d1.id);
      assert.strictEqual(d.noAnswerTotal, 1);
      assert.strictEqual(d.noAnswerStreak, 1);
      assert.ok(d.lastNoAnswerAt && d.noAnswerActive);
      assert.ok(d.firstResponseAt, 'bosqich o\'zgarishi — birinchi javob');
      assert.strictEqual(d.firstResponseVia, 'stage');
      const tasks = await prisma.task.findMany({ where: { dealId: d1.id, completed: false } });
      assert.strictEqual(tasks.length, 1, 'bitta ochiq qo\'ng\'iroq vazifasi');
      assert.strictEqual(tasks[0].dueTime, nc.time);
      assert.strictEqual(tasks[0].dueDate.toISOString(), signals.tashkentToDate(nc.date, nc.time).toISOString());
      const log = await prisma.activityLog.findFirst({ where: { dealId: d1.id, action: 'NO_ANSWER' } });
      assert.ok(/Ko'tarmadi: 1\/3/.test(log.details));
    });

    await test('ikki marta bosish: shu bosqichni qayta yuborish sanamaydi', async () => {
      const r = await stage(d1.id, { stageId: sNo.id, nextCall: tashkentIn(3) });
      assert.strictEqual(r.status, 200);
      const d = await get(d1.id);
      assert.strictEqual(d.noAnswerTotal, 1);
      assert.strictEqual(d.noAnswerStreak, 1);
    });

    await test('"Yangi"ga qaytish ketma-ketni saqlaydi; 2-urinish oldingi vazifani yopadi', async () => {
      assert.strictEqual((await stage(d1.id, { stageId: sNew.id })).status, 200);
      assert.strictEqual((await get(d1.id)).noAnswerStreak, 1);
      assert.strictEqual((await stage(d1.id, { stageId: sNo.id, nextCall: tashkentIn(4) })).status, 200);
      const d = await get(d1.id);
      assert.strictEqual(d.noAnswerTotal, 2);
      assert.strictEqual(d.noAnswerStreak, 2);
      const open = await prisma.task.findMany({ where: { dealId: d1.id, completed: false } });
      assert.strictEqual(open.length, 1);
      const closed = await prisma.task.findFirst({ where: { dealId: d1.id, completed: true, result: { contains: "Ko'tarmadi" } } });
      assert.ok(closed, 'oldingi qo\'ng\'iroq vazifasi "Ko\'tarmadi" natijasi bilan yopiladi');
    });

    await test('3-urinish (limit): bildirishnoma operator va rahbarga; avtomatik otkaz YO\'Q', async () => {
      await stage(d1.id, { stageId: sNew.id });
      const r = await stage(d1.id, { stageId: sNo.id, nextCall: tashkentIn(5) });
      assert.strictEqual(r.status, 200);
      const d = await get(d1.id);
      assert.strictEqual(d.noAnswerStreak, 3);
      assert.strictEqual(d.stageId, sNo.id, 'avtomatik otkaz qilinmaydi');
      assert.notStrictEqual(d.status, 'lost');
      for (const tok of [tO, tA]) {
        const n = await api(tok, 'GET', '/api/notifications');
        assert.ok(n.json.some(x => x.type === 'no_answer' && x.dealId === d1.id), 'bildirishnoma ko\'rinishi kerak');
      }
      const log = await prisma.activityLog.findFirst({ where: { dealId: d1.id, action: 'NO_ANSWER' }, orderBy: { id: 'desc' } });
      assert.ok(/otkazga o'tkazishni ko'rib chiqing/.test(log.details));
    });

    await test('gaplashilgan bosqich: ketma-ket 0, jami qoladi; bildirishnoma yo\'qoladi', async () => {
      assert.strictEqual((await stage(d1.id, { stageId: sTalk.id })).status, 200);
      const d = await get(d1.id);
      assert.strictEqual(d.noAnswerStreak, 0);
      assert.strictEqual(d.noAnswerTotal, 3);
      assert.strictEqual(d.noAnswerActive, false);
      assert.ok(await prisma.activityLog.findFirst({ where: { dealId: d1.id, action: 'NO_ANSWER_RESET' } }));
      const n = await api(tA, 'GET', '/api/notifications');
      assert.ok(!n.json.some(x => x.type === 'no_answer' && x.dealId === d1.id));
    });

    await test('PARALLEL so\'rovlar (bir vaqtda 3 ta) — faqat bir marta sanaladi', async () => {
      const d2 = await mk();
      const rs = await Promise.all([1, 2, 3].map(() => stage(d2.id, { stageId: sNo.id, nextCall: tashkentIn(2) })));
      assert.ok(rs.every(r => r.status === 200 || r.status >= 400));
      const d = await get(d2.id);
      assert.strictEqual(d.noAnswerTotal, 1, `jami ${d.noAnswerTotal}`);
      assert.strictEqual(d.noAnswerStreak, 1);
    });

    await test('umumiy tahrir (PATCH /:id) — o\'sha qoida, o\'sha natija', async () => {
      const d3 = await mk();
      const bad = await api(tO, 'PATCH', `/api/deals/${d3.id}`, { stageId: sNo.id });
      assert.strictEqual(bad.status, 400);
      assert.strictEqual(bad.json.needNextCall, true);
      const ok = await api(tO, 'PATCH', `/api/deals/${d3.id}`, { stageId: sNo.id, nextCall: tashkentIn(2) });
      assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
      const d = await get(d3.id);
      assert.strictEqual(d.noAnswerTotal, 1);
      assert.strictEqual(await prisma.task.count({ where: { dealId: d3.id, completed: false } }), 1, 'ikki vazifa yaratilmasligi kerak');
    });

    await test('ommaviy amal — har sdelka bir marta, bosqich tarixi yoziladi', async () => {
      const a = await mk(), b = await mk();
      const bad = await api(tA, 'PATCH', '/api/deals/bulk/stage', { ids: [a.id, b.id], stageId: sNo.id });
      assert.strictEqual(bad.status, 400);
      const ok = await api(tA, 'PATCH', '/api/deals/bulk/stage', { ids: [a.id, b.id], stageId: sNo.id, nextCall: tashkentIn(2) });
      assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
      for (const id of [a.id, b.id]) {
        const d = await get(id);
        assert.strictEqual(d.noAnswerTotal, 1);
        assert.strictEqual(await prisma.dealStageHistory.count({ where: { dealId: id, toStageId: sNo.id } }), 1);
        assert.strictEqual(await prisma.task.count({ where: { dealId: id, completed: false } }), 1);
      }
      await api(tA, 'PATCH', '/api/deals/bulk/stage', { ids: [a.id, b.id], stageId: sNo.id, nextCall: tashkentIn(2) });
      assert.strictEqual((await get(a.id)).noAnswerTotal, 1, 'qayta ommaviy amal sanamaydi');
    });

    await test('vazifa orqali (POST /api/tasks) — sana+vaqt majburiy, vazifaning o\'zi = keyingi qo\'ng\'iroq', async () => {
      const d4 = await mk();
      const bad = await api(tO, 'POST', '/api/tasks', { title: 'Qo\'ng\'iroq', dealId: d4.id, stageId: sNo.id });
      assert.strictEqual(bad.status, 400);
      const nc = tashkentIn(2);
      const ok = await api(tO, 'POST', '/api/tasks', { title: 'Qo\'ng\'iroq', dealId: d4.id, stageId: sNo.id, dueDate: nc.date, dueTime: nc.time, actionType: 'Qayta aloqa' });
      assert.ok([200, 201].includes(ok.status), JSON.stringify(ok.json));
      const d = await get(d4.id);
      assert.strictEqual(d.noAnswerTotal, 1);
      assert.strictEqual(await prisma.task.count({ where: { dealId: d4.id } }), 1, 'qo\'shimcha vazifa yaratilmaydi');
    });

    await test('birinchi javob: qo\'ng\'iroq/xabar — bir marta yoziladi, yopilgan lidga tegilmaydi', async () => {
      const d5 = await mk();
      const n1 = await signals.markFirstResponse({ tenantId: t1.id, clientId: client.id, via: 'call' });
      assert.ok(n1 >= 1);
      const first = (await get(d5.id)).firstResponseAt;
      assert.ok(first);
      assert.strictEqual((await get(d5.id)).firstResponseVia, 'call');
      await new Promise(r => setTimeout(r, 20));
      await signals.markFirstResponse({ tenantId: t1.id, clientId: client.id, via: 'message' });
      assert.strictEqual((await get(d5.id)).firstResponseAt.getTime(), first.getTime(), 'qayta yozilmaydi');
      const lost = await mk({ status: 'lost', stageId: sLost.id });
      await signals.markFirstResponse({ tenantId: t1.id, clientId: client.id, via: 'message' });
      assert.strictEqual((await get(lost.id)).firstResponseAt, null);
    });

    await test('sozlama API: limit 2 — 2-urinishda limit; noto\'g\'ri qiymat 400', async () => {
      assert.strictEqual((await api(tA, 'PATCH', '/api/settings/deal-signals', { config: { timer: { greenMin: 30, redMin: 10 }, noAnswer: { limit: 2 } } })).status, 400);
      assert.strictEqual((await api(tO, 'PATCH', '/api/settings/deal-signals', { config: { timer: { greenMin: 5, redMin: 15 }, noAnswer: { limit: 2 } } })).status, 403);
      const ok = await api(tA, 'PATCH', '/api/settings/deal-signals', { config: { timer: { greenMin: 5, redMin: 15 }, noAnswer: { limit: 2 } } });
      assert.strictEqual(ok.status, 200);
      const g = await api(tO, 'GET', '/api/settings/deal-signals');
      assert.strictEqual(g.json.config.noAnswer.limit, 2);
      const d6 = await mk();
      await stage(d6.id, { stageId: sNo.id, nextCall: tashkentIn(2) });
      await stage(d6.id, { stageId: sNew.id });
      await stage(d6.id, { stageId: sNo.id, nextCall: tashkentIn(2) });
      const log = await prisma.activityLog.findFirst({ where: { dealId: d6.id, action: 'NO_ANSWER' }, orderBy: { id: 'desc' } });
      assert.ok(/2\/2/.test(log.details) && /otkazga/.test(log.details));
    });

    await test('eski lidlar: bosqichlar tarixidan bir marta to\'ldiriladi', async () => {
      const old = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Eski', pipelineId: pl.id, stageId: sNo.id, clientId: client.id } });
      const h = (from, to, minAgo) => prisma.dealStageHistory.create({ data: { tenantId: t1.id, dealId: old.id, fromStageId: from, toStageId: to, changedAt: new Date(Date.now() - minAgo * 60000) } });
      await h(null, sNew.id, 100);
      await h(sNew.id, sNo.id, 90);   // 1
      await h(sNo.id, sTalk.id, 80);  // gaplashildi → ketma-ket 0
      await h(sTalk.id, sNo.id, 70);  // 2
      await h(sNo.id, sNew.id, 60);   // yangi — ketma-ket saqlanadi
      await h(sNew.id, sNo.id, 50);   // 3
      await prisma.companySettings.updateMany({ where: { tenantId: t1.id }, data: { dealSignalsBackfilledAt: null } });
      const r = await signals.backfillTenant(t1.id);
      assert.strictEqual(r.skipped, false);
      const d = await get(old.id);
      assert.strictEqual(d.noAnswerTotal, 3);
      assert.strictEqual(d.noAnswerStreak, 2);
      assert.strictEqual(d.noAnswerActive, true, 'hozir Ko\'tarmadi\'da');
      assert.ok(d.firstResponseAt && Math.abs(d.firstResponseAt - (Date.now() - 90 * 60000)) < 5000, 'birinchi haqiqiy o\'zgarish');
      // Ikkinchi marta — o'tkazib yuboriladi, jonli qiymatlar o'zgarmaydi
      assert.strictEqual((await signals.backfillTenant(t1.id)).skipped, true);
      // Jonli hisoblagichga ega lid backfill'da bosib yozilmaydi
      const live = await get(d1.id);
      assert.strictEqual(live.noAnswerTotal, 3);
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.task.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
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
  if (failed > 0) throw new Error(`${failed} ta lid signallari testi yiqildi`);
}

if (require.main === module) {
  runDealSignalsTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDealSignalsTests;
