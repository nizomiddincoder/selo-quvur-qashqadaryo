/**
 * OY YOPISH (TARIX) testlari.
 *
 *  • "ochiq davr" filtri: yopilgan oy yozuvlari oddiy so'rovlarda
 *    (to'g'ridan-to'g'ri va ichma-ich include/_count) ko'rinmaydi;
 *  • yopish: ishlangan sdelkalar + xarajatlar + bajarilgan vazifalar tarixga
 *    o'tadi; ishlanmagan lead, bajarilmagan vazifa va Trello qoladi; hisobot
 *    raqamlari to'g'ri; oylik kartochkasi nolga qaytadi;
 *  • yopish sanasidan KEYIN yaratilgan yozuvlar yangi oyda qoladi;
 *  • kompaniyalar ajratilgan: boshqa kompaniya yozuviga tegilmaydi;
 *  • sdelkani qaytarish va oxirgi oyni qayta ochish hammasini tiklaydi;
 *  • avtomatik yopish: o'tgan oylar oyma-oy yopiladi, takrorlanmaydi, lead
 *    ikki oyda sanalmaydi, qayta ochilgan oy shu oy davomida yopilmaydi;
 *  • API: faqat admin; tasdiqsiz yopilmaydi; tarifda yo'q bo'lsa 404.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { hasModule } = require('../src/config/edition');
const periods = require('../src/services/periodClose');

const PORT = 3098;
const BASE = `http://127.0.0.1:${PORT}`;
const ALL = prisma.ALL_PERIODS;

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

async function runPeriodCloseTests() {
  console.log('\n==================================================');
  console.log('🗓️  RUNNING PERIOD CLOSE (TARIX) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Filtr mantig'i (bazasiz) ──
  const scope = prisma.__applyOpenPeriodScope;
  await test('filtr: deal/task/expense o\'qishlariga closedPeriodId: null qo\'shiladi', async () => {
    assert.deepStrictEqual(scope('deal', 'findMany', { where: { tenantId: 1 } }).where, { tenantId: 1, closedPeriodId: null });
    assert.deepStrictEqual(scope('expense', 'count', undefined).where, { closedPeriodId: null });
    assert.deepStrictEqual(scope('task', 'groupBy', { by: ['status'] }).where, { closedPeriodId: null });
  });
  await test('filtr: aniq ko\'rsatilgan davr, ALL_PERIODS, findUnique va yozish — tegilmaydi', async () => {
    assert.deepStrictEqual(scope('deal', 'findMany', { where: { closedPeriodId: 7 } }).where, { closedPeriodId: 7 });
    const all = scope('deal', 'count', { where: { tenantId: 1, ...ALL } }).where;
    assert.strictEqual(all.closedPeriodId, undefined);
    assert.deepStrictEqual(scope('deal', 'findUnique', { where: { id: 1 } }).where, { id: 1 });
    const w = { where: { managerId: 5 }, data: { managerId: null } };
    assert.strictEqual(scope('deal', 'updateMany', w), w, 'yozish toraytirilmasligi kerak');
    const other = { where: { tenantId: 1 } };
    assert.strictEqual(scope('client', 'findMany', other), other, 'boshqa model o\'zgarmasligi kerak');
  });
  await test('filtr: ichma-ich include / select / _count ham ochiq davr bilan cheklanadi', async () => {
    const a = scope('pipelineStage', 'findMany', { include: { deals: { where: { managerId: 2 }, include: { tasks: true } }, _count: { select: { deals: true } } } });
    assert.deepStrictEqual(a.include.deals.where, { managerId: 2, closedPeriodId: null });
    assert.deepStrictEqual(a.include.deals.include.tasks, { where: { closedPeriodId: null } });
    assert.deepStrictEqual(a.include._count.select.deals, { where: { closedPeriodId: null } });
    const b = scope('client', 'findUnique', { where: { id: 1 }, select: { deals: { select: { id: true } }, owner: true } });
    assert.deepStrictEqual(b.select.deals.where, { closedPeriodId: null });
    assert.strictEqual(b.select.owner, true);
  });
  await test('yopish sanasi: oy boshida — o\'tgan oy oxiri; kelajak sana rad etiladi', async () => {
    const d = periods.resolveEndDate(null, new Date(2026, 10, 3, 12, 0, 0));
    assert.strictEqual(periods.monthKey(d), '2026-10');
    assert.strictEqual(d.getDate(), 31);
    const mid = new Date(2026, 9, 20, 12, 0, 0);
    assert.strictEqual(periods.resolveEndDate(null, mid).getTime(), mid.getTime());
    assert.throws(() => periods.resolveEndDate('2030-01-01', mid));
    assert.throws(() => periods.resolveEndDate('2026-02-31', mid));
    assert.strictEqual(periods.monthTitle(new Date(2026, 9, 31)), '2026-yil Oktabr');
  });

  // ── Baza bilan ──
  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'PC test ' + stamp, slug: 'pc-test-' + stamp } });
  const t2 = await prisma.tenant.create({ data: { name: 'PC test2 ' + stamp, slug: 'pc-test2-' + stamp } });
  const tenantIds = [t1.id, t2.id];
  let server = null;

  try {
    const mk = (tid, n, role) => prisma.user.create({ data: {
      tenantId: tid, role, email: `pc-${n}-${stamp}@test.local`, fullName: `PC ${n}`, password: 'x', isActive: true
    } });
    const admin = await mk(t1.id, 'admin', 'admin');
    const mgr = await mk(t1.id, 'mgr', 'manager');
    const op = await mk(t1.id, 'op', 'operator');
    await mk(t2.id, 'admin2', 'admin');

    const pipeline = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const stage = (name, order, extra) => prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pipeline.id, name, order, ...extra } });
    const sNew = await stage('Yangi', 1);
    const sWon = await stage('Sotildi', 2, { isWon: true });
    const sLost = await stage('Otkaz', 3, { isLost: true });
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Test mijoz', phone: '+998900000001' } });

    const past = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    const deal = (data) => prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pipeline.id, clientId: client.id, managerId: mgr.id, createdAt: past, ...data } });
    const dWon1 = await deal({ productName: 'CRM Pro', amount: 5000000, paidAmount: 3000000, costPrice: 1000000, stageId: sWon.id, source: 'instagram' });
    const dWon2 = await deal({ productName: 'CRM Basic', amount: 2000000, paidAmount: 2000000, costPrice: 0, stageId: sWon.id, source: 'target' });
    const dLost = await deal({ productName: 'Rad etdi', amount: 900000, stageId: sLost.id, source: 'instagram' });
    const dOpen = await deal({ productName: 'Jarayonda', amount: 700000, stageId: sNew.id, source: 'oddiy' });
    // Boshqa kompaniya — hech qachon tegilmasligi kerak
    const foreign = await prisma.deal.create({ data: { tenantId: t2.id, productName: 'Begona', amount: 1, createdAt: past } });

    await prisma.expense.create({ data: { tenantId: t1.id, description: 'Reklama', amount: 800000, category: 'marketing', createdAt: past } });
    await prisma.expense.create({ data: { tenantId: t1.id, description: 'Ijara', amount: 200000, category: 'rent', createdAt: past } });
    const tDone = await prisma.task.create({ data: { tenantId: t1.id, title: 'Bajarilgan', completed: true, status: 'completed', assignedToId: mgr.id, dealId: dWon1.id, createdAt: past } });
    const tOpen = await prisma.task.create({ data: { tenantId: t1.id, title: 'Bajarilmagan', completed: false, assignedToId: mgr.id, createdAt: past } });
    const board = await prisma.taskBoard.create({ data: { name: 'Loyiha', tenant: { connect: { id: t1.id } }, createdBy: { connect: { id: admin.id } } } });
    const tTrello = await prisma.task.create({ data: { tenantId: t1.id, title: 'Trello kartochka', completed: true, boardId: board.id, createdAt: past } });

    await prisma.managerSalary.create({ data: { tenantId: t1.id, managerId: mgr.id, baseSalary: 3000000, advance: 500000, bonus: 200000, kpiBonus: 0 } });
    const fineMonth = periods.monthKey(new Date());
    await prisma.managerFine.create({ data: { tenantId: t1.id, managerId: mgr.id, amount: 100000, reason: 'Kechikish', month: fineMonth } });

    let period = null;

    await test('oldindan ko\'rish bazaga hech narsa yozmaydi va to\'g\'ri sanaydi', async () => {
      const today = new Date();
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const p = await periods.preview(t1.id, iso);
      assert.deepStrictEqual(p.counts, { deals: 3, carried: 1, newLeads: 4, expenses: 2, tasks: 1 });
      assert.strictEqual(p.summary.managers.every(m => !('_saved' in m)), true, 'ichki maydon brauzerga chiqmasligi kerak');
      assert.strictEqual(await prisma.closedPeriod.count({ where: { tenantId: t1.id } }), 0);
      assert.strictEqual(await prisma.deal.count({ where: { tenantId: t1.id } }), 4);
    });

    await test('yopish: ishlangan sdelkalar, xarajatlar va bajarilgan vazifa tarixga o\'tadi; ishlanmagan lead qoladi', async () => {
      const today = new Date();
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      period = await periods.closePeriod({ tenantId: t1.id, userId: admin.id, endDate: iso, note: 'test <b>' });
      assert.strictEqual(period.dealsCount, 3);
      assert.strictEqual(period.expensesCount, 2);
      assert.strictEqual(period.tasksCount, 1);
      assert.ok(!period.note.includes('<'), 'izoh tozalanishi kerak');
      // Voronkada faqat ishlanmagan lead
      const left = await prisma.deal.findMany({ where: { tenantId: t1.id }, select: { id: true } });
      assert.deepStrictEqual(left.map(d => d.id), [dOpen.id]);
      assert.strictEqual(await prisma.expense.count({ where: { tenantId: t1.id } }), 0);
      // Hech narsa o'chirilmagan
      assert.strictEqual(await prisma.deal.count({ where: { tenantId: t1.id, ...ALL } }), 4);
      assert.strictEqual(await prisma.deal.count({ where: { tenantId: t1.id, closedPeriodId: period.id } }), 3);
    });

    await test('bajarilmagan vazifa va Trello kartochkasi yangi oyda qoladi', async () => {
      const left = await prisma.task.findMany({ where: { tenantId: t1.id }, select: { id: true } });
      const ids = left.map(t => t.id);
      assert.ok(ids.includes(tOpen.id), 'bajarilmagan vazifa yo\'qolmasligi kerak');
      assert.ok(!ids.includes(tDone.id), 'bajarilgan vazifa tarixga o\'tishi kerak');
      assert.ok(ids.includes(tTrello.id), 'Trello kartochkasiga tegilmasligi kerak');
    });

    await test('bosqich nomi va natija sdelkada muzlatiladi', async () => {
      const w = await prisma.deal.findUnique({ where: { id: dWon1.id } });
      assert.strictEqual(w.archivedOutcome, 'won');
      assert.strictEqual(w.archivedStageName, 'Sotildi');
      assert.strictEqual((await prisma.deal.findUnique({ where: { id: dLost.id } })).archivedOutcome, 'lost');
      const o = await prisma.deal.findUnique({ where: { id: dOpen.id } });
      assert.strictEqual(o.closedPeriodId, null);
      assert.strictEqual(o.archivedOutcome, null);
    });

    await test('hisobot raqamlari: savdo, xarajat, sof foyda, oylik', async () => {
      const s = periods.parseSummary(period.summary);
      assert.strictEqual(s.sales.leads, 4);
      assert.strictEqual(s.sales.handled, 3);
      assert.strictEqual(s.sales.carried, 1);
      assert.strictEqual(s.sales.wonCount, 2);
      assert.strictEqual(s.sales.wonAmount, 7000000);
      assert.strictEqual(s.sales.lostCount, 1);
      assert.strictEqual(s.sales.openCount, 1);
      assert.strictEqual(s.sales.paid, 5000000);
      assert.strictEqual(s.sales.debt, 2000000);
      assert.strictEqual(s.sales.conversion, 50);
      assert.strictEqual(s.expenses.total, 1000000);
      assert.strictEqual(s.expenses.byCategory.marketing, 800000);
      // 7 000 000 − 1 000 000 (tan narx) − 1 000 000 (xarajat)
      assert.strictEqual(s.netProfit, 5000000);
      const m = s.managers.find(x => x.id === mgr.id);
      assert.strictEqual(m.wonCount, 2);
      assert.strictEqual(m.kpiBonus, 2 * s.kpiPerDeal, 'KPI = yutilgan sdelka × stavka');
      // Oylik + KPI + Bonus − Avans − Jarima
      assert.strictEqual(m.payout, 3000000 + 2 * s.kpiPerDeal + 200000 - 500000 - 100000);
      assert.strictEqual(s.tasks.done, 1);
      assert.strictEqual(s.tasks.carried, 1);
      const ig = s.sources.find(x => x.source === 'instagram');
      assert.strictEqual(ig.leads, 2);
      assert.strictEqual(ig.won, 1);
    });

    await test('oylik kartochkasi: avans/bonus nolga qaytadi, asosiy oylik qoladi', async () => {
      const sal = await prisma.managerSalary.findFirst({ where: { tenantId: t1.id, managerId: mgr.id } });
      assert.strictEqual(sal.baseSalary, 3000000);
      assert.strictEqual(sal.advance, 0);
      assert.strictEqual(sal.bonus, 0);
    });

    await test('ichma-ich o\'qishda ham yopilgan sdelkalar ko\'rinmaydi', async () => {
      const st = await prisma.pipelineStage.findMany({ where: { tenantId: t1.id }, include: { deals: true, _count: { select: { deals: true } } } });
      assert.ok(st.every(x => x.deals.every(d => d.id === dOpen.id)));
      assert.strictEqual(st.reduce((n, x) => n + x._count.deals, 0), 1);
      const c = await prisma.client.findFirst({ where: { id: client.id, tenantId: t1.id }, include: { deals: true } });
      assert.deepStrictEqual(c.deals.map(d => d.id), [dOpen.id]);
    });

    await test('boshqa kompaniya yozuviga tegilmaydi', async () => {
      const f = await prisma.deal.findUnique({ where: { id: foreign.id } });
      assert.strictEqual(f.closedPeriodId, null);
      assert.strictEqual(await prisma.closedPeriod.count({ where: { tenantId: t2.id } }), 0);
    });

    await test('yopish sanasidan keyin yaratilgan sdelka yangi oyda qoladi', async () => {
      const fresh = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Yangi oy', amount: 100, stageId: sNew.id, pipelineId: pipeline.id } });
      const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
      const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
      await assert.rejects(() => periods.closePeriod({ tenantId: t1.id, userId: admin.id, endDate: iso }), /ma'lumot yo'q/);
      assert.strictEqual((await prisma.deal.findUnique({ where: { id: fresh.id } })).closedPeriodId, null);
      await prisma.deal.delete({ where: { id: fresh.id } });
    });

    await test('sdelkani qaytarish: voronkaga tushadi, ikkinchi marta qaytarib bo\'lmaydi', async () => {
      await periods.restoreDeal(t1.id, dWon2.id);
      const d = await prisma.deal.findFirst({ where: { id: dWon2.id, tenantId: t1.id } });
      assert.ok(d, 'qaytarilgan sdelka ochiq davrda ko\'rinishi kerak');
      assert.strictEqual(d.archivedOutcome, null);
      assert.strictEqual(d.stageId, sWon.id);
      await assert.rejects(() => periods.restoreDeal(t1.id, dWon2.id), /topilmadi/);
      await assert.rejects(() => periods.restoreDeal(t2.id, dLost.id), /topilmadi/, 'boshqa kompaniya qaytara olmasligi kerak');
    });

    await test('bosqichi o\'chirilgan sdelka qaytarilsa — birinchi bosqichga tushadi', async () => {
      await prisma.deal.updateMany({ where: { id: dLost.id }, data: { stageId: null } });
      await periods.restoreDeal(t1.id, dLost.id);
      const d = await prisma.deal.findUnique({ where: { id: dLost.id } });
      assert.strictEqual(d.stageId, sNew.id);
      assert.strictEqual(d.closedPeriodId, null);
    });

    // ── API ──
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const tAdmin = sign(admin), tMgr = sign(mgr), tOp = sign(op);
    server = await startServer();

    if (!hasModule('history')) {
      await test('tarifda Tarix yo\'q — barcha marshrutlar 404', async () => {
        assert.strictEqual((await api(tAdmin, 'GET', '/api/history/periods')).status, 404);
        assert.strictEqual((await api(tAdmin, 'POST', '/api/history/close', { confirm: true })).status, 404);
      });
    } else {
      await test('API: menejer va operator → 403 (faqat admin)', async () => {
        for (const t of [tMgr, tOp]) {
          assert.strictEqual((await api(t, 'GET', '/api/history/periods')).status, 403);
          assert.strictEqual((await api(t, 'POST', '/api/history/close', { confirm: true })).status, 403);
          assert.strictEqual((await api(t, 'POST', `/api/history/periods/${period.id}/reopen`, { confirm: true })).status, 403);
          assert.strictEqual((await api(t, 'GET', `/api/history/periods/${period.id}/export.csv`)).status, 403);
        }
      });
      await test('API: ro\'yxat, hisobot va sdelkalar; ichki maydonlar chiqmaydi', async () => {
        const list = await api(tAdmin, 'GET', '/api/history/periods');
        assert.strictEqual(list.status, 200);
        assert.strictEqual(list.json.periods.length, 1);
        assert.strictEqual(list.json.reopenableId, period.id);
        const tot = list.json.totals[0];
        assert.strictEqual(tot.months, 1);
        assert.strictEqual(tot.leads, 4);
        assert.strictEqual(tot.handled, 3);
        assert.strictEqual(tot.expenses, 1000000);
        assert.strictEqual(tot.netProfit, 5000000);
        assert.strictEqual(list.json.periods[0].carried, 1);
        const one = await api(tAdmin, 'GET', `/api/history/periods/${period.id}`);
        assert.strictEqual(one.json.summary.sales.wonAmount, 7000000);
        assert.ok(!JSON.stringify(one.json).includes('_saved'));
        const deals = await api(tAdmin, 'GET', `/api/history/periods/${period.id}/deals?outcome=won`);
        assert.strictEqual(deals.json.total, 1, 'bittasi avval voronkaga qaytarilgan');
        const search = await api(tAdmin, 'GET', `/api/history/periods/${period.id}/deals?search=${encodeURIComponent('CRM Pro')}`);
        assert.strictEqual(search.json.total, 1);
      });
      await test('API: boshqa kompaniya davri → 404; tasdiqsiz yopish/ochish → 400', async () => {
        const other = sign(await prisma.user.findFirst({ where: { tenantId: t2.id } }));
        assert.strictEqual((await api(other, 'GET', `/api/history/periods/${period.id}`)).status, 404);
        assert.strictEqual((await api(other, 'POST', `/api/history/periods/${period.id}/reopen`, { confirm: true })).status, 404);
        assert.strictEqual((await api(other, 'POST', `/api/history/deals/${dWon1.id}/restore`)).status, 404);
        assert.strictEqual((await api(tAdmin, 'POST', '/api/history/close', {})).status, 400);
        assert.strictEqual((await api(tAdmin, 'POST', `/api/history/periods/${period.id}/reopen`, {})).status, 400);
      });
      await test('API: yopilgan sdelkani oddiy marshrut orqali o\'zgartirib bo\'lmaydi', async () => {
        const r = await api(tAdmin, 'PUT', `/api/deals/${dWon1.id}`, { amount: 1 });
        assert.ok([403, 404].includes(r.status), `kutilgan 404, keldi ${r.status}`);
        assert.strictEqual((await prisma.deal.findUnique({ where: { id: dWon1.id } })).amount, 5000000);
      });
    }

    await test('qayta ochish: yozuvlar va oylik kartochkasi tiklanadi, hisobot o\'chadi', async () => {
      const r = await periods.reopenPeriod(t1.id, period.id);
      assert.strictEqual(r.deals, 1, 'tarixda qolgan 1 ta sdelka qaytishi kerak (2 tasi avval qaytarilgan)');
      assert.strictEqual(await prisma.deal.count({ where: { tenantId: t1.id } }), 4);
      assert.strictEqual(await prisma.expense.count({ where: { tenantId: t1.id } }), 2);
      assert.strictEqual(await prisma.closedPeriod.count({ where: { tenantId: t1.id } }), 0);
      const sal = await prisma.managerSalary.findFirst({ where: { tenantId: t1.id, managerId: mgr.id } });
      assert.strictEqual(sal.advance, 500000);
      assert.strictEqual(sal.bonus, 200000);
      const w = await prisma.deal.findUnique({ where: { id: dWon1.id } });
      assert.strictEqual(w.archivedOutcome, null);
    });

    await test('faqat eng oxirgi yopilgan oyni qayta ochish mumkin', async () => {
      const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const p1 = await periods.closePeriod({ tenantId: t1.id, userId: admin.id, endDate: iso(new Date()) });
      await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Keyingi oy', amount: 5, stageId: sNew.id, pipelineId: pipeline.id } });
      const p2 = await periods.closePeriod({ tenantId: t1.id, userId: admin.id, endDate: iso(new Date()) });
      assert.notStrictEqual(p1.title, p2.title, 'bir oyda ikkinchi yopish alohida nom olishi kerak');
      await assert.rejects(() => periods.reopenPeriod(t1.id, p1.id), /eng oxirgi/);
      await periods.reopenPeriod(t1.id, p2.id);
      await periods.reopenPeriod(t1.id, p1.id);
      assert.strictEqual(await prisma.closedPeriod.count({ where: { tenantId: t1.id } }), 0);
    });

    // ── Avtomatik yopish (faqat 'history' moduli bor tarifda) ──
    if (hasModule('history')) {
      const t3 = await prisma.tenant.create({ data: { name: 'PC test3 ' + stamp, slug: 'pc-test3-' + stamp } });
      tenantIds.push(t3.id);
      const pl3 = await prisma.pipeline.create({ data: { tenantId: t3.id, name: 'Asosiy', isDefault: true } });
      const st3 = (name, order, extra) => prisma.pipelineStage.create({ data: { tenantId: t3.id, pipelineId: pl3.id, name, order, ...extra } });
      const n3 = await st3('Yangi', 1), w3 = await st3('Sotildi', 2, { isWon: true }), l3 = await st3('Otkaz', 3, { isLost: true });
      const c3 = await prisma.client.create({ data: { tenantId: t3.id, name: 'Avto mijoz', phone: '+998900000003' } });
      const m3 = await prisma.user.create({ data: { tenantId: t3.id, role: 'manager', email: `pc-m3-${stamp}@test.local`, fullName: 'PC m3', password: 'x', isActive: true } });
      await prisma.managerSalary.create({ data: { tenantId: t3.id, managerId: m3.id, baseSalary: 1000000, advance: 300000, bonus: 0, kpiBonus: 0 } });
      const d3 = (createdAt, stageId, amount) => prisma.deal.create({ data: { tenantId: t3.id, pipelineId: pl3.id, clientId: c3.id, managerId: m3.id, productName: 'Avto', amount, stageId, createdAt } });
      const at = (m, d, h = 12) => new Date(2026, m, d, h, 0, 0);
      const augWon = await d3(at(7, 10), w3.id, 100);
      const augOpen = await d3(at(7, 20), n3.id, 200);
      const sepLost = await d3(at(8, 5), l3.id, 300);
      const octWon = await d3(at(9, 31, 23), w3.id, 400);
      const octOpen = await d3(at(9, 15), n3.id, 500);
      const novNew = await d3(new Date(2026, 10, 1, 0, 1), n3.id, 600);
      await prisma.expense.create({ data: { tenantId: t3.id, description: 'Avg', amount: 10, category: 'other', createdAt: at(7, 11) } });
      await prisma.expense.create({ data: { tenantId: t3.id, description: 'Okt', amount: 40, category: 'other', createdAt: at(9, 11) } });
      const nowNov = new Date(2026, 10, 4, 10, 0, 0);
      const list3 = () => prisma.closedPeriod.findMany({ where: { tenantId: t3.id }, orderBy: { endDate: 'asc' } });
      const summ = (p) => periods.parseSummary(p.summary);

      await test('avto: o\'tgan oylar oyma-oy yopiladi, joriy oy va ishlanmagan leadlar qoladi', async () => {
        const closed = await periods.runAutoClose({ now: nowNov, tenantId: t3.id });
        assert.deepStrictEqual(closed.map(p => p.month), ['2026-08', '2026-09', '2026-10']);
        assert.deepStrictEqual(closed.map(p => p.title), ['2026-yil Avgust', '2026-yil Sentabr', '2026-yil Oktabr']);
        assert.deepStrictEqual(closed.map(p => p.dealsCount), [1, 1, 1]);
        assert.deepStrictEqual(closed.map(p => p.expensesCount), [1, 0, 1]);
        assert.deepStrictEqual(closed.map(p => summ(p).sales.leads), [2, 1, 2], 'lead kelgan oyida sanaladi');
        assert.deepStrictEqual(closed.map(p => summ(p).sales.carried), [1, 1, 2]);
        assert.strictEqual((await prisma.deal.findUnique({ where: { id: octWon.id } })).closedPeriodId, closed[2].id, 'oyning oxirgi soati ham shu oyga');
        const left = (await prisma.deal.findMany({ where: { tenantId: t3.id }, select: { id: true }, orderBy: { id: 'asc' } })).map(d => d.id);
        assert.deepStrictEqual(left, [augOpen.id, octOpen.id, novNew.id]);
        assert.strictEqual(closed[0].closedById, null);
        assert.strictEqual(summ(closed[0]).auto, true);
      });

      await test('avto: oylik faqat oxirgi oyda hisoblanadi va faqat bir marta nolga qaytadi', async () => {
        const [aug, , oct] = await list3();
        assert.strictEqual(summ(aug).payrollSkipped, true);
        assert.strictEqual(summ(aug).payroll.accrued, 0);
        assert.strictEqual(summ(aug).salariesReset, false);
        assert.strictEqual(summ(oct).payrollSkipped, false);
        assert.strictEqual(summ(oct).managers.find(m => m.id === m3.id).advance, 300000);
        const sal = await prisma.managerSalary.findFirst({ where: { tenantId: t3.id, managerId: m3.id } });
        assert.strictEqual(sal.advance, 0);
        assert.strictEqual(sal.baseSalary, 1000000);
      });

      await test('avto: takror va parallel chaqirish hech narsa qo\'shmaydi', async () => {
        const rs = await Promise.all([periods.runAutoClose({ now: nowNov, tenantId: t3.id }), periods.runAutoClose({ now: new Date(2026, 10, 30), tenantId: t3.id })]);
        assert.deepStrictEqual(rs.map(r => r.length), [0, 0]);
        assert.strictEqual((await list3()).length, 3);
      });

      await test('avto: keyingi oy — natija chiqqan eski lead tarixga o\'tadi, lead qayta sanalmaydi', async () => {
        await prisma.deal.update({ where: { id: augOpen.id }, data: { stageId: w3.id } });
        const parallel = await Promise.all([
          periods.runAutoClose({ now: new Date(2026, 11, 1, 0, 5), tenantId: t3.id }),
          periods.runAutoClose({ now: new Date(2026, 11, 1, 0, 5), tenantId: t3.id })
        ]);
        assert.strictEqual(parallel.flat().length, 1, 'parallel chaqiruvda oy bir marta yopiladi');
        const nov = parallel.flat()[0];
        assert.strictEqual(nov.month, '2026-11');
        assert.strictEqual(nov.startDate.getTime(), new Date(2026, 10, 1).getTime(), 'davr oy boshidan');
        const s = summ(nov);
        assert.strictEqual(s.sales.leads, 1, 'faqat noyabrda kelgan lead');
        assert.strictEqual(s.sales.wonCount, 1, 'avgustdagi lead noyabrda zakaz bo\'ldi');
        assert.strictEqual(s.sales.wonAmount, 200);
        assert.strictEqual(s.sales.carried, 2);
        const leads = (await list3()).reduce((n, p) => n + summ(p).sales.leads, 0);
        assert.strictEqual(leads, 6, 'oylar yig\'indisi = haqiqiy lead soni');
      });

      await test('avto: bo\'sh oy yopilmaydi', async () => {
        const r = await periods.runAutoClose({ now: new Date(2027, 0, 2), tenantId: t3.id });
        assert.deepStrictEqual(r.map(p => p.month), []);
        assert.strictEqual((await list3()).length, 4);
      });

      await test('avto: admin qayta ochgan oy shu oy davomida yopilmaydi, keyingi oy yopiladi', async () => {
        const now = new Date(2026, 11, 3);
        const novP = (await list3()).pop();
        await periods.reopenPeriod(t3.id, novP.id, { now });
        assert.deepStrictEqual(await periods.runAutoClose({ now: new Date(2026, 11, 20), tenantId: t3.id }), []);
        assert.strictEqual((await list3()).length, 3);
        const next = await periods.runAutoClose({ now: new Date(2027, 0, 1, 0, 5), tenantId: t3.id });
        assert.deepStrictEqual(next.map(p => p.month), ['2026-11'], 'dekabrda yozuv yo\'q — faqat noyabr');
        assert.strictEqual(await prisma.deal.count({ where: { id: sepLost.id, closedPeriodId: null } }), 0);
      });

      // ── 5-noyabr hodisasi: ochiq ustundagi, lekin statusi eskirgan lid ──
      const t4 = await prisma.tenant.create({ data: { name: 'PC test4 ' + stamp, slug: 'pc-test4-' + stamp } });
      tenantIds.push(t4.id);
      const pl4 = await prisma.pipeline.create({ data: { tenantId: t4.id, name: 'Asosiy', isDefault: true } });
      const st4 = (name, order, extra) => prisma.pipelineStage.create({ data: { tenantId: t4.id, pipelineId: pl4.id, name, order, ...extra } });
      const qa4 = await st4('Qayta aloqa', 1, { kind: 'callback' }), w4 = await st4('100% Zakaz', 2, { isWon: true, statusType: 'won' }), l4 = await st4('Otkaz', 3, { isLost: true, statusType: 'lost' });
      const c4 = await prisma.client.create({ data: { tenantId: t4.id, name: 'Qodirxon mijozi', phone: '+998900000004' } });
      const op4 = await prisma.user.create({ data: { tenantId: t4.id, role: 'operator', email: `pc-q-${stamp}@test.local`, fullName: 'Qodirxon', password: 'x', isActive: true } });
      await prisma.managerSalary.create({ data: { tenantId: t4.id, managerId: op4.id, baseSalary: 2000000, advance: 400000, bonus: 50000, kpiBonus: 0 } });
      const d4 = (stageId, status, amount) => prisma.deal.create({ data: { tenantId: t4.id, pipelineId: pl4.id, clientId: c4.id, managerId: op4.id, productName: 'Lid', amount, stageId, status, createdAt: new Date(2026, 9, 10, 12) } });
      const won4 = await d4(w4.id, 'won', 1000);
      const lost4 = await d4(l4.id, 'lost', 0);
      const staleLost = await d4(qa4.id, 'lost', 0);   // "Otkaz"dan qaytarilgan / bosqichsiz otkaz
      const staleWon = await d4(qa4.id, 'won', 700);    // yutilgandan qaytarilgan
      const live4 = await d4(qa4.id, 'new', 0);
      // Nomidan "won" turi taxmin qilingan, lekin yutilgan deb belgilanmagan bosqich
      const z90 = await st4('90% Zakaz', 4, { kind: 'won' });
      const at90 = await d4(z90.id, 'new', 900);

      await test('natija bosqichdan: "Qayta aloqa" ustunidagi lid statusi eskirgan bo\'lsa ham voronkada qoladi', async () => {
        const [oct] = await periods.runAutoClose({ now: new Date(2026, 10, 5, 11), tenantId: t4.id });
        assert.strictEqual(oct.dealsCount, 2);
        const left = (await prisma.deal.findMany({ where: { tenantId: t4.id }, select: { id: true }, orderBy: { id: 'asc' } })).map(d => d.id);
        assert.deepStrictEqual(left, [staleLost.id, staleWon.id, live4.id, at90.id], '90% Zakaz (faqat nomidan taxmin) — ochiq');
      });

      await test('tuzatish: 1-versiya avtomatik davri — noto\'g\'ri ketgan lidlar qaytadi, hisobot va oylik to\'g\'ri', async () => {
        // Eski (1-versiya) holatni tiklaymiz: eskirgan statusli lidlar ham tarixga ketgan
        const oct = await prisma.closedPeriod.findFirst({ where: { tenantId: t4.id } });
        const old = periods.parseSummary(oct.summary);
        old.version = 1;
        old.sales.lostCount += 1; old.sales.wonCount += 1;
        await prisma.closedPeriod.update({ where: { id: oct.id }, data: { summary: JSON.stringify(old), dealsCount: 4 } });
        await prisma.deal.update({ where: { id: staleLost.id }, data: { closedPeriodId: oct.id, archivedOutcome: 'lost', archivedStageName: 'Qayta aloqa' } });
        await prisma.deal.update({ where: { id: staleWon.id }, data: { closedPeriodId: oct.id, archivedOutcome: 'won', archivedStageName: 'Qayta aloqa' } });
        // Yopilgandan keyin kiritilgan noyabr avansi — tuzatishda o'chmasligi kerak
        await prisma.managerSalary.updateMany({ where: { tenantId: t4.id }, data: { advance: 999 } });
        // Davrdan keyin yaratilgan sdelka shu davrga tushmasligi kerak
        const restoredByUser = await prisma.deal.create({ data: { tenantId: t4.id, pipelineId: pl4.id, clientId: c4.id, managerId: op4.id, productName: 'Noyabr', amount: 50, stageId: w4.id, status: 'won', createdAt: new Date(2026, 10, 6, 12) } });

        const r = await periods.repairAutoPeriods(t4.id);
        assert.strictEqual(r.restored, 2);
        assert.strictEqual(r.periods.length, 1);
        const p = r.periods[0];
        assert.strictEqual(p.title, oct.title);
        assert.strictEqual(p.endDate.getTime(), oct.endDate.getTime());
        assert.strictEqual(p.closedAt.getTime(), oct.closedAt.getTime());
        assert.strictEqual(p.dealsCount, 2);
        const s = periods.parseSummary(p.summary);
        assert.strictEqual(s.version, 2);
        assert.strictEqual(s.auto, true);
        assert.strictEqual(s.sales.wonCount, 1);
        assert.strictEqual(s.sales.lostCount, 1);
        assert.strictEqual(s.sales.carried, 4);
        const m = s.managers.find(x => x.id === op4.id);
        assert.strictEqual(m.advance, 400000, 'oylik yopilgan paytdagi holatdan');
        assert.strictEqual(m.bonus, 50000);
        assert.strictEqual((await prisma.managerSalary.findFirst({ where: { tenantId: t4.id } })).advance, 999, 'kartochka qayta nolga tushmaydi');
        const open = (await prisma.deal.findMany({ where: { tenantId: t4.id }, select: { id: true }, orderBy: { id: 'asc' } })).map(d => d.id);
        assert.deepStrictEqual(open, [staleLost.id, staleWon.id, live4.id, at90.id, restoredByUser.id]);
        assert.strictEqual(await prisma.deal.count({ where: { id: won4.id, closedPeriodId: p.id } }), 1);
        assert.strictEqual(await prisma.deal.count({ where: { id: lost4.id, closedPeriodId: p.id } }), 1);
      });

      await test('tuzatish: noto\'g\'ri tasniflangan lid bo\'lmasa ma\'lumotga tegilmaydi', async () => {
        const p = await prisma.closedPeriod.findFirst({ where: { tenantId: t4.id } });
        const s = periods.parseSummary(p.summary); s.version = 1;
        await prisma.closedPeriod.update({ where: { id: p.id }, data: { summary: JSON.stringify(s) } });
        const r = await periods.repairAutoPeriods(t4.id);
        assert.deepStrictEqual([r.wrong, r.restored, r.periods.length], [0, 0, 0]);
        const after = await prisma.closedPeriod.findFirst({ where: { tenantId: t4.id } });
        assert.strictEqual(after.id, p.id, 'davr qayta yaratilmagan');
        assert.strictEqual(periods.parseSummary(after.summary).version, 2);
      });

      await test('tuzatish takror chaqirilsa hech narsa qilmaydi', async () => {
        assert.strictEqual(await periods.repairAutoPeriods(t4.id), null);
        assert.strictEqual(await prisma.closedPeriod.count({ where: { tenantId: t4.id } }), 1);
      });
    }
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.closedPeriod.deleteMany({ where: w }).catch(() => {});
    await prisma.task.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.taskBoard.deleteMany({ where: w }).catch(() => {});
    await prisma.expense.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.managerFine.deleteMany({ where: w }).catch(() => {});
    await prisma.managerSalary.deleteMany({ where: w }).catch(() => {});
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
  if (failed > 0) throw new Error(`${failed} ta oy yopish testi yiqildi`);
}

if (require.main === module) {
  runPeriodCloseTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runPeriodCloseTests;
