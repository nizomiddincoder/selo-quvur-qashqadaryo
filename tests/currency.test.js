/**
 * VALYUTA testlari (Markaziy bank kursi, sdelka valyutasi, hisobotlar).
 *
 * Tarmoqqa chiqilmaydi: kurslar bazaga 2001-yil sanalari bilan qo'yiladi
 * (haqiqiy kurslar bilan to'qnashmaydi) va sdelkalar o'sha sanalarda
 * yaratiladi — natija har doim bir xil.
 *
 *  • kurs: kerakli kundan oldingi eng yaqin kurs (dam olish kunlari);
 *    konvertatsiya ikki tomonga, EUR→USD so'm orqali; kurs yo'q → null;
 *  • asosiy valyuta so'm bo'lsa — hech narsa o'zgarmaydi (mavjud raqamlar);
 *  • asosiy valyuta $: so'mdagi sdelka O'Z sanasidagi kurs bilan $ ga;
 *  • API: sozlamada noto'g'ri valyuta 400; sdelka valyutasi saqlanadi,
 *    noto'g'ri 400, to'lovi bor sdelkada almashtirib bo'lmaydi; yangi
 *    sdelka asosiy valyutada ochiladi; ro'yxatda amountRep; Tahlil (kpis)
 *    tushumi asosiy valyutada; oylik so'mda qoladi;
 *  • Tarix hisoboti asosiy valyutada, valyuta yozib qo'yiladi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const currency = require('../src/services/currency');

const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;
const TEST_RATES = [
  { ccy: 'USD', date: '2001-01-03', rate: 10000 },
  { ccy: 'USD', date: '2001-01-10', rate: 12000 },
  { ccy: 'EUR', date: '2001-01-03', rate: 11000 }
];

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

async function runCurrencyTests() {
  console.log('\n==================================================');
  console.log('💱 RUNNING CURRENCY TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Sof mantiq (bazasiz) ──
  const map = new Map([
    ['USD', [{ date: '2001-01-03', rate: 10000 }, { date: '2001-01-10', rate: 12000 }]],
    ['EUR', [{ date: '2001-01-03', rate: 11000 }]]
  ]);
  currency.__setCacheForTests(map);

  await test('kurs: shu kundan oldingi eng yaqin kurs (dam olish kunlari)', async () => {
    assert.strictEqual(currency.rateOn('USD', '2001-01-03'), 10000);
    assert.strictEqual(currency.rateOn('USD', '2001-01-07'), 10000, 'yakshanba — oxirgi ish kuni kursi');
    assert.strictEqual(currency.rateOn('USD', '2001-01-10'), 12000);
    assert.strictEqual(currency.rateOn('USD', '2001-02-01'), 12000);
    assert.strictEqual(currency.rateOn('USD', '2000-12-01'), 10000, 'juda eski sana — eng birinchi ma\'lum kurs');
    assert.strictEqual(currency.rateOn('UZS', '2001-01-03'), 1);
    assert.strictEqual(currency.rateOn('GBP', '2001-01-03'), null);
  });
  await test('konvertatsiya: so\'m↔$, € → $ (so\'m orqali), yaxlitlash, kurs yo\'q → null', async () => {
    assert.strictEqual(currency.convert(12000000, 'UZS', 'USD', '2001-01-05'), 1200);
    assert.strictEqual(currency.convert(1200, 'USD', 'UZS', '2001-01-05'), 12000000);
    assert.strictEqual(currency.convert(100, 'EUR', 'USD', '2001-01-05'), 110);
    assert.strictEqual(currency.convert(10001, 'UZS', 'USD', '2001-01-05'), 1, '2 xonagacha yaxlitlanadi');
    assert.strictEqual(currency.convert(1234.567, 'USD', 'USD'), 1234.57);
    assert.strictEqual(currency.convert(0, 'USD', 'UZS', '2001-01-05'), 0);
    assert.strictEqual(currency.convert(5, 'USD', 'UZS', '2001-01-05') > 0, true);
    currency.__setCacheForTests(new Map());
    assert.strictEqual(currency.convert(5, 'USD', 'UZS', '2001-01-05'), null, 'kurs bo\'lmasa jim noto\'g\'ri raqam emas — null');
    currency.__setCacheForTests(map);
  });
  await test('Markaziy bank sanasi o\'qiladi', async () => {
    assert.strictEqual(currency.__parseCbuDate('14.10.2026'), '2026-10-14');
    assert.strictEqual(currency.__parseCbuDate('2026-10-14'), null);
  });

  // ── Baza bilan ──
  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'FX test ' + stamp, slug: 'fx-test-' + stamp } });
  const tenantIds = [t1.id];
  let server = null;
  const ALL = prisma.ALL_PERIODS;

  try {
    for (const r of TEST_RATES) {
      await prisma.exchangeRate.upsert({ where: { ccy_date: { ccy: r.ccy, date: r.date } }, update: { rate: r.rate }, create: r });
    }
    await currency.loadCache();

    const admin = await prisma.user.create({ data: { tenantId: t1.id, role: 'admin', email: `fx-a-${stamp}@test.local`, fullName: 'FX admin', password: 'x', isActive: true } });
    const won = await prisma.pipelineStage.create({ data: { tenantId: t1.id, name: 'Sotildi', isWon: true } });
    const day = (d) => new Date(2001, 0, d, 12, 0, 0);
    // 12 000 000 so'm (3-yanvar, kurs 10 000) va 500 $ (11-yanvar, kurs 12 000)
    const dSom = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'So\'mda', amount: 12000000, paidAmount: 6000000, currency: 'UZS', stageId: won.id, managerId: admin.id, createdAt: day(5) } });
    const dUsd = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Dollarda', amount: 500, paidAmount: 0, currency: 'USD', stageId: won.id, managerId: admin.id, createdAt: day(11) } });
    await prisma.expense.create({ data: { tenantId: t1.id, description: 'Reklama', amount: 2400000, category: 'marketing', date: day(11), createdAt: day(11) } });

    if (!currency.enabled()) {
      await test('tarifda modul yo\'q — konvertatsiya yo\'q, hisobot doim so\'mda', async () => {
        await prisma.companySettings.create({ data: { tenantId: t1.id, currency: 'USD' } });
        const fx = await currency.context(t1.id);
        assert.strictEqual(fx.currency, 'UZS', 'sozlamada USD bo\'lsa ham');
        assert.strictEqual(fx.enabled, false);
        assert.strictEqual(fx.normalizeDeal({ ...dUsd }).amount, 500, 'summa o\'zgarmaydi');
        const { summary } = await require('../src/services/periodClose').__collect(t1.id, new Date());
        assert.strictEqual(summary.currency, 'UZS');
      });
    } else {
    await test('asosiy valyuta so\'m: sdelkalar o\'zgarmaydi, $ sdelka so\'mga', async () => {
      await prisma.companySettings.create({ data: { tenantId: t1.id, currency: 'UZS' } });
      const fx = await currency.context(t1.id);
      assert.strictEqual(fx.currency, 'UZS');
      const som = fx.normalizeDeal({ ...dSom });
      assert.strictEqual(som.amount, 12000000);
      assert.strictEqual(fx.normalizeDeal({ ...dUsd }).amount, 6000000, '500 $ × 12 000');
    });

    await test('asosiy valyuta $: har sdelka O\'Z sanasidagi kurs bilan', async () => {
      await prisma.companySettings.updateMany({ where: { tenantId: t1.id }, data: { currency: 'USD' } });
      const fx = await currency.context(t1.id);
      assert.strictEqual(fx.currency, 'USD');
      const som = fx.normalizeDeal({ ...dSom });
      assert.strictEqual(som.amount, 1200, '12 mln / 10 000 (5-yanvar kursi)');
      assert.strictEqual(som.paidAmount, 600);
      assert.strictEqual(som._origCurrency, 'UZS');
      assert.strictEqual(fx.normalizeDeal({ ...dUsd }).amount, 500, '$ sdelka o\'zgarmaydi');
      assert.strictEqual(fx.normalizeExpense({ amount: 2400000, date: day(11) }).amount, 200, 'xarajat o\'z sanasidagi kurs bilan');
    });

    await test('Tarix hisoboti asosiy valyutada, oylik so\'mda, valyuta yozib qo\'yiladi', async () => {
      const { summary } = await require('../src/services/periodClose').__collect(t1.id, new Date());
      assert.strictEqual(summary.currency, 'USD');
      assert.strictEqual(summary.salaryCurrency, 'UZS');
      assert.strictEqual(summary.sales.wonAmount, 1700, '1200 + 500');
      assert.strictEqual(summary.sales.paid, 600);
      assert.strictEqual(summary.expenses.total, 200);
      assert.strictEqual(summary.netProfit, 1500);
    });

    }

    // ── API (modul yo'q tarifda o'tkazib yuboriladi — xulq yuqorida tekshirildi) ──
    if (currency.enabled()) {
    const token = jwt.sign({ id: admin.id, pv: passwordVersion(admin.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    server = await startServer();

    await test('API: sozlamada noto\'g\'ri valyuta → 400; to\'g\'risi saqlanadi', async () => {
      assert.strictEqual((await api(token, 'PATCH', '/api/settings/company', { currency: 'RUB' })).status, 400);
      assert.strictEqual((await api(token, 'PATCH', '/api/settings/company', { currency: 'usd' })).status, 400);
      assert.strictEqual((await api(token, 'PATCH', '/api/settings/company', { currency: 'USD' })).status, 200);
      const s = await prisma.companySettings.findFirst({ where: { tenantId: t1.id } });
      assert.strictEqual(s.currency, 'USD');
      const st = await api(token, 'GET', '/api/settings/currency');
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.json.currency, 'USD');
    });

    await test('API: Tahlil (kpis) tushumi asosiy valyutada', async () => {
      const r = await api(token, 'GET', '/api/dashboard/kpis?filter=all');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.currency, 'USD');
      assert.strictEqual(r.json.totalRevenue, 1700);
      assert.strictEqual(r.json.totalExpenses, 200);
    });

    await test('API: sdelkalar ro\'yxati — o\'z valyutasida + amountRep (asosiy valyutada)', async () => {
      const r = await api(token, 'GET', '/api/deals');
      const som = r.json.find(d => d.id === dSom.id);
      const usd = r.json.find(d => d.id === dUsd.id);
      assert.strictEqual(som.amount, 12000000);
      assert.strictEqual(som.currency, 'UZS');
      assert.strictEqual(som.amountRep, 1200);
      assert.strictEqual(usd.amountRep, 500);
    });

    await test('API: yangi sdelka asosiy valyutada ($) ochiladi; aniq so\'ralgani saqlanadi', async () => {
      const a = await api(token, 'POST', '/api/deals', { productName: 'Yangi', amount: 100, source: 'oddiy' });
      assert.ok([200, 201].includes(a.status), `status ${a.status}: ${JSON.stringify(a.json)}`);
      const created = await prisma.deal.findFirst({ where: { tenantId: t1.id, productName: 'Yangi' } });
      assert.strictEqual(created.currency, 'USD');
      const b = await api(token, 'POST', '/api/deals', { productName: 'Yangi som', amount: 100, source: 'oddiy', currency: 'UZS' });
      assert.ok([200, 201].includes(b.status));
      assert.strictEqual((await prisma.deal.findFirst({ where: { tenantId: t1.id, productName: 'Yangi som' } })).currency, 'UZS');
    });

    await test('API: sdelka valyutasi o\'zgaradi, noto\'g\'ri → 400, tarixga yoziladi', async () => {
      const d = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Almashtirish', amount: 0, currency: 'UZS', managerId: admin.id } });
      assert.strictEqual((await api(token, 'PATCH', `/api/deals/${d.id}`, { currency: 'GBP' })).status, 400);
      assert.strictEqual((await api(token, 'PATCH', `/api/deals/${d.id}`, { currency: 'USD', amount: 750 })).status, 200);
      const x = await prisma.deal.findUnique({ where: { id: d.id } });
      assert.strictEqual(x.currency, 'USD');
      assert.strictEqual(x.amount, 750);
      const act = await prisma.activityLog.findFirst({ where: { dealId: d.id, action: "Valyuta o'zgartirildi" } });
      assert.ok(act && act.details === 'Valyuta: UZS → USD');
    });

    await test('API: to\'lovi bor sdelkada valyutani almashtirib bo\'lmaydi', async () => {
      const d = await prisma.deal.create({ data: { tenantId: t1.id, productName: 'Tolovli', amount: 1000, currency: 'USD', managerId: admin.id } });
      const p = await api(token, 'POST', `/api/deals/${d.id}/payments`, { amount: 400 });
      assert.strictEqual(p.status, 201);
      assert.strictEqual(p.json.currency, 'USD');
      const r = await api(token, 'PATCH', `/api/deals/${d.id}`, { currency: 'UZS' });
      assert.strictEqual(r.status, 400);
      assert.ok(/to'lov/.test(r.json.message));
      assert.strictEqual((await prisma.deal.findUnique({ where: { id: d.id } })).currency, 'USD');
      const same = await api(token, 'PATCH', `/api/deals/${d.id}`, { currency: 'USD', notes: 'ok' });
      assert.strictEqual(same.status, 200, 'valyuta o\'zgarmasa to\'lovlar to\'sqinlik qilmaydi');
    });
    }
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.dealPayment.deleteMany({ where: w }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.task.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.expense.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
    for (const r of TEST_RATES) await prisma.exchangeRate.deleteMany({ where: { ccy: r.ccy, date: r.date } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta valyuta testi yiqildi`);
}

if (require.main === module) {
  runCurrencyTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runCurrencyTests;
