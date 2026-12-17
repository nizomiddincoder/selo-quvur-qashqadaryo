/**
 * SDELKA TO'LOVLARI DAFTARI testlari (1-to'lov, 2-to'lov, ...).
 *
 *  • 50% + qoldiq: to'lovlar tartib bilan yoziladi, Deal.paidAmount doim
 *    yig'indiga teng;
 *  • qoldiqdan ortiq, nol/manfiy, kelajak sanali to'lov rad etiladi;
 *    summasi yo'q sdelkaga to'lov kiritilmaydi;
 *  • eski (qo'lda kiritilgan) paidAmount bitta yozuvga aylanadi — pul
 *    yo'qolmaydi, ikki marta ham yozilmaydi;
 *  • daftar bor sdelkada tahrirlash oynasi paidAmount'ni bosib yubormaydi;
 *  • kirish nazorati: begona kompaniya 404, ruxsatsiz operator 403,
 *    o'chirish faqat admin/menejer;
 *  • AI qo'ng'iroq tahlili sdelkaga ISM bo'yicha biriktirilmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const payments = require('../src/services/dealPayments');
const { hasModule } = require('../src/config/edition');

const PORT = 3099;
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

async function runDealPaymentsTests() {
  console.log('\n==================================================');
  console.log('💵 RUNNING DEAL PAYMENTS TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'DP test ' + stamp, slug: 'dp-test-' + stamp } });
  const t2 = await prisma.tenant.create({ data: { name: 'DP test2 ' + stamp, slug: 'dp-test2-' + stamp } });
  const tenantIds = [t1.id, t2.id];
  let server = null;

  try {
    const mk = (tid, n, role, access) => prisma.user.create({ data: {
      tenantId: tid, role, email: `dp-${n}-${stamp}@test.local`, fullName: `DP ${n}`, password: 'x', isActive: true, allowedSections: access || null
    } });
    const admin = await mk(t1.id, 'admin', 'admin');
    const mgr = await mk(t1.id, 'mgr', 'manager');
    const opEdit = await mk(t1.id, 'op', 'operator', JSON.stringify({ sections: [], actions: ['deals.edit'] }));
    const opView = await mk(t1.id, 'opv', 'operator', JSON.stringify({ sections: [], actions: [] }));
    const admin2 = await mk(t2.id, 'admin2', 'admin');

    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Rustam', phone: '+998901112233' } });
    const mkDeal = (data) => prisma.deal.create({ data: { tenantId: t1.id, productName: 'Selo Pro', clientId: client.id, managerId: opEdit.id, ...data } });
    const deal = await mkDeal({ amount: 10000000 });
    const reload = () => prisma.deal.findUnique({ where: { id: deal.id } });
    const base = (d) => ({ tenantId: t1.id, deal: d, userId: admin.id });

    await test('yangi sdelka: to\'lov yo\'q, qoldiq = summa', async () => {
      const r = await payments.list(t1.id, deal);
      assert.strictEqual(r.payments.length, 0);
      assert.strictEqual(r.paid, 0);
      assert.strictEqual(r.remaining, 10000000);
      assert.strictEqual(r.percent, 0);
    });

    await test('1-to\'lov 50%: paidAmount yangilanadi, foiz 50', async () => {
      const r = await payments.add({ ...base(deal), amount: '5 000 000', method: 'transfer', note: '50% boshlang\'ich <b>' });
      assert.strictEqual(r.n, 1);
      assert.strictEqual(r.paid, 5000000);
      assert.strictEqual(r.fullyPaid, false);
      assert.ok(!r.payment.note.includes('<'), 'izoh tozalanishi kerak');
      assert.strictEqual((await reload()).paidAmount, 5000000);
      const l = await payments.list(t1.id, await reload());
      assert.strictEqual(l.percent, 50);
      assert.strictEqual(l.payments[0].methodLabel, "Pul o'tkazmasi");
      assert.strictEqual(l.payments[0].createdBy, 'DP admin');
    });

    await test('qoldiqdan ortiq, nol, manfiy va kelajak sanali to\'lov rad etiladi', async () => {
      const d = await reload();
      await assert.rejects(() => payments.add({ ...base(d), amount: 5000001 }), /qoldiqdan ko'p/);
      await assert.rejects(() => payments.add({ ...base(d), amount: 0 }), /0 dan katta/);
      await assert.rejects(() => payments.add({ ...base(d), amount: -100 }), /0 dan katta/);
      await assert.rejects(() => payments.add({ ...base(d), amount: 'abc' }), /0 dan katta/);
      await assert.rejects(() => payments.add({ ...base(d), amount: 1000, paidAt: '2099-01-01' }), /Kelajak/);
      await assert.rejects(() => payments.add({ ...base(d), amount: 1000, paidAt: '2026-02-31' }), /Sana/);
      assert.strictEqual((await reload()).paidAmount, 5000000, 'rad etilgan to\'lov yozilmasligi kerak');
    });

    await test('2-to\'lov qoldiq: to\'liq to\'landi, keyin yana qo\'shib bo\'lmaydi', async () => {
      const r = await payments.add({ ...base(await reload()), amount: 5000000, note: 'Topshirilganda' });
      assert.strictEqual(r.n, 2);
      assert.strictEqual(r.fullyPaid, true);
      const l = await payments.list(t1.id, await reload());
      assert.strictEqual(l.remaining, 0);
      assert.strictEqual(l.percent, 100);
      assert.deepStrictEqual(l.payments.map(p => p.n), [1, 2]);
      const full = await reload();
      await assert.rejects(() => payments.add({ ...base(full), amount: 1 }), /to'liq to'langan/);
    });

    await test('to\'lovni o\'chirish: yig\'indi kamayadi; begona sdelka/kompaniya orqali o\'chmaydi', async () => {
      const l = await payments.list(t1.id, await reload());
      const second = l.payments[1];
      await assert.rejects(() => payments.remove({ tenantId: t2.id, dealId: deal.id, paymentId: second.id }), /topilmadi/);
      const other = await mkDeal({ amount: 1000 });
      await assert.rejects(() => payments.remove({ tenantId: t1.id, dealId: other.id, paymentId: second.id }), /topilmadi/);
      const r = await payments.remove({ tenantId: t1.id, dealId: deal.id, paymentId: second.id });
      assert.strictEqual(r.paid, 5000000);
      assert.strictEqual((await reload()).paidAmount, 5000000);
    });

    await test('summasi yo\'q sdelkaga to\'lov kiritilmaydi', async () => {
      const empty = await mkDeal({ amount: 0 });
      await assert.rejects(() => payments.add({ ...base(empty), amount: 1000 }), /summasini kiriting/);
    });

    await test('eski qo\'lda kiritilgan paidAmount bitta yozuvga aylanadi (ikki marta emas)', async () => {
      const legacy = await mkDeal({ amount: 8000000, paidAmount: 3000000 });
      const a = await payments.list(t1.id, legacy);
      assert.strictEqual(a.payments.length, 1);
      assert.strictEqual(a.paid, 3000000);
      const b = await payments.list(t1.id, await prisma.deal.findUnique({ where: { id: legacy.id } }));
      assert.strictEqual(b.payments.length, 1, 'takror ochilganda ikkinchi yozuv yaratilmasligi kerak');
      const r = await payments.add({ ...base(await prisma.deal.findUnique({ where: { id: legacy.id } })), amount: 5000000 });
      assert.strictEqual(r.n, 2);
      assert.strictEqual(r.paid, 8000000);
    });

    // ── API ──
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const tAdmin = sign(admin), tMgr = sign(mgr), tOp = sign(opEdit), tOpView = sign(opView), tOther = sign(admin2);
    server = await startServer();
    const url = `/api/deals/${deal.id}/payments`;

    if (!hasModule('payments')) {
      await test('tarifda to\'lovlar daftari yo\'q — marshrutlar 404', async () => {
        assert.strictEqual((await api(tAdmin, 'GET', url)).status, 404);
        assert.strictEqual((await api(tAdmin, 'POST', url, { amount: 1000 })).status, 404);
        assert.strictEqual((await api(tAdmin, 'DELETE', `${url}/1`)).status, 404);
      });
    } else {
    await test('API: operator (deals.edit) to\'lov qo\'shadi; ruxsatsiz operator → 403', async () => {
      const r = await api(tOp, 'POST', url, { amount: 2000000, note: 'Naqd', method: 'cash' });
      assert.strictEqual(r.status, 201);
      assert.strictEqual(r.json.paid, 7000000);
      assert.strictEqual(r.json.payments.length, 2);
      assert.strictEqual((await api(tOpView, 'POST', url, { amount: 1000 })).status, 403);
      assert.strictEqual((await reload()).paidAmount, 7000000);
    });

    await test('API: noto\'g\'ri summa → 400, xabar tushunarli', async () => {
      const r = await api(tAdmin, 'POST', url, { amount: 99000000 });
      assert.strictEqual(r.status, 400);
      assert.ok(/qoldiq/.test(r.json.message));
    });

    await test('API: begona kompaniya → 404 (o\'qish, qo\'shish, o\'chirish)', async () => {
      assert.strictEqual((await api(tOther, 'GET', url)).status, 404);
      assert.strictEqual((await api(tOther, 'POST', url, { amount: 1000 })).status, 404);
      const l = await api(tAdmin, 'GET', url);
      assert.strictEqual((await api(tOther, 'DELETE', `${url}/${l.json.payments[0].id}`)).status, 404);
    });

    await test('API: o\'chirish — operator 403; begona sdelkadagi menejer 404; o\'z sdelkasida menejer o\'chiradi', async () => {
      const l = await api(tAdmin, 'GET', url);
      const last = l.json.payments[l.json.payments.length - 1];
      assert.strictEqual((await api(tOp, 'DELETE', `${url}/${last.id}`)).status, 403);
      // Menejer faqat o'ziga biriktirilgan sdelkani ko'radi (utils/dealAccess.js)
      assert.strictEqual((await api(tMgr, 'DELETE', `${url}/${last.id}`)).status, 404);
      assert.strictEqual((await reload()).paidAmount, 7000000);
      await prisma.deal.update({ where: { id: deal.id }, data: { ownerId: mgr.id } });
      const r = await api(tMgr, 'DELETE', `${url}/${last.id}`);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.paid, 5000000);
    });

    await test('API: daftar bor sdelkada tahrirlash paidAmount\'ni bosib yubormaydi', async () => {
      const r = await api(tAdmin, 'PATCH', `/api/deals/${deal.id}`, { paidAmount: 1, notes: 'izoh' });
      assert.strictEqual(r.status, 200);
      assert.strictEqual((await reload()).paidAmount, 5000000);
    });

    await test('API: to\'lov sdelka tarixida (activity) ko\'rinadi', async () => {
      const r = await api(tAdmin, 'GET', `/api/deals/${deal.id}/activity`);
      assert.ok(r.json.some(a => a.action === 'PAYMENT_ADDED' && /1-to'lov|2-to'lov/.test(a.details)));
      assert.ok(r.json.some(a => a.action === 'PAYMENT_DELETED'));
    });

    }

    await test('AI tahlili sdelkaga ISM bo\'yicha biriktirilmaydi (boshqa "Rustam"ning qo\'ng\'irog\'i)', async () => {
      await prisma.callLog.create({ data: {
        tenantId: t1.id, fromNumber: '+998977777777', toNumber: '101', clientName: 'Rustam',
        aiSummary: 'Boshqa mijoz bilan suhbat', aiScore: 9, aiAnalyzedAt: new Date()
      } });
      const r = await api(tAdmin, 'GET', `/api/deals/${deal.id}/ai-insights`);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.length, 0, 'ismi bir xil boshqa mijozning tahlili chiqmasligi kerak');
      await prisma.callLog.create({ data: {
        tenantId: t1.id, fromNumber: '+998901112233', toNumber: '101', clientName: 'Rustam',
        aiSummary: 'Shu mijoz bilan suhbat', aiScore: 7, aiAnalyzedAt: new Date()
      } });
      const r2 = await api(tAdmin, 'GET', `/api/deals/${deal.id}/ai-insights`);
      assert.strictEqual(r2.json.length, 1, 'telefon raqami mos kelgan tahlil chiqishi kerak');
      assert.strictEqual(r2.json[0].aiScore, 7);
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.callLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealPayment.deleteMany({ where: w }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: w }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta to'lov testi yiqildi`);
}

if (require.main === module) {
  runDealPaymentsTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDealPaymentsTests;
