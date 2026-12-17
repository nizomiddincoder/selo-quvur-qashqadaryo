// Nasiya: jadval va to'lovlar (src/services/nasiyaSchedule.js + dealPayments.js).
// Qoida: to'lov reestri (DealPayment) — haqiqat manbai; oylar qoplanishi
// har to'lovdan keyin qayta hisoblanadi. Raqamlar haqiqiy holatdan:
// shartnoma 12 500 000, boshlang'ich 3 750 000, qoldiq 6 oyga.
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const sched = require('../src/services/nasiyaSchedule');
const dealPayments = require('../src/services/dealPayments');

module.exports = async function runNasiyaPaymentTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🧪 NASIYA — JADVAL VA TO\'LOVLAR');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  await test('1. Jadval: oylik butun, qoldiq oxirgi oyda, jami = shartnoma − badal', async () => {
    const p = sched.buildSchedule({ total: 12500000, downPayment: 3750000, months: 6, firstDue: '2026-01-31' });
    assert.strictEqual(p.length, 6);
    assert.strictEqual(p.reduce((s, i) => s + i.amount, 0), 8750000);
    assert.strictEqual(p[0].amount, 1458333);
    assert.strictEqual(p[5].amount, 8750000 - 1458333 * 5);
  });

  await test('2. Jadval: 31-yanvar → 28-fevral (mart emas), oy nomi o\'zbekcha', async () => {
    const p = sched.buildSchedule({ total: 600, months: 3, firstDue: '2026-01-31' });
    assert.deepStrictEqual(p.map(i => i.dueKey), ['2026-01-31', '2026-02-28', '2026-03-31']);
    assert.strictEqual(p[1].month, 'Fevral 2026');
  });

  await test('3. Jadval: noto\'g\'ri kiritish rad etiladi', async () => {
    assert.throws(() => sched.buildSchedule({ total: 100, downPayment: 100, months: 2, firstDue: '2026-01-01' }), /Boshlang'ich/);
    assert.throws(() => sched.buildSchedule({ total: 100, months: 0, firstDue: '2026-01-01' }), /Muddat/);
    assert.throws(() => sched.buildSchedule({ total: 100, months: 2, firstDue: 'ertaga' }), /sana/);
  });

  await test('4. Holat: kechikish oy muddatidan (shartnoma sanasidan emas), muddat kuni hali kechikmagan', async () => {
    const deal = { amount: 1000, paidAmount: 0 };
    const inst = [{ id: 1, dueDate: '2026-03-10', amount: 500, paidAmount: 0 }, { id: 2, dueDate: '2026-04-10', amount: 500, paidAmount: 0 }];
    let st = sched.status(deal, inst, '2026-03-10');
    assert.strictEqual(st.overdueDays, 0, 'muddat kuni — hali kechikmagan');
    assert.strictEqual(st.next.date, '2026-03-10');
    st = sched.status(deal, inst, '2026-04-20');
    assert.strictEqual(st.overdueDays, 41);
    assert.strictEqual(st.bucket, '31-60');
    assert.strictEqual(st.overdueAmount, 1000);
  });

  // ── Bazada: reestr + qayta hisoblash ──
  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const tenant = await prisma.tenant.create({ data: { name: 'NS test ' + stamp, slug: 'ns-test-' + stamp } });
  const tenantId = tenant.id;
  try {
    const deal = await prisma.deal.create({ data: { tenantId, productName: 'Konditsioner', title: 'Konditsioner', amount: 12500000 } });
    for (const it of sched.buildSchedule({ total: 12500000, downPayment: 3750000, months: 6, firstDue: '2026-01-15' })) {
      await prisma.installment.create({ data: { tenantId, dealId: deal.id, dueDate: it.dueDate, amount: it.amount, month: it.month } });
    }
    const months = async () => (await prisma.installment.findMany({ where: { tenantId, dealId: deal.id }, orderBy: { dueDate: 'asc' } })).map(i => (i.paid ? 'P' : i.paidAmount > 0 ? 'p' : '-'));
    const pay = (amount) => dealPayments.add({ tenantId, deal, userId: null, amount });

    await test('5. Boshlang\'ich to\'lov oylarni yopmaydi', async () => {
      await pay(3750000);
      assert.deepStrictEqual(await months(), ['-', '-', '-', '-', '-', '-']);
    });

    await test('6. Qisman to\'lov: 300k + 1 158 333 → 1-oy yopiladi, ikki marta sanalmaydi', async () => {
      await pay(300000);
      assert.deepStrictEqual(await months(), ['p', '-', '-', '-', '-', '-']);
      const r = await pay(1158333);
      assert.deepStrictEqual(await months(), ['P', '-', '-', '-', '-', '-']);
      assert.strictEqual(r.paid, 3750000 + 1458333);
    });

    await test('7. Ikki yarim oylik to\'lov: 2 oy yopiladi, keyingisi qisman', async () => {
      await pay(Math.round(1458333 * 2.5));
      assert.deepStrictEqual(await months(), ['P', 'P', 'P', 'p', '-', '-']);
    });

    await test('8. To\'lov o\'chirilsa oylar o\'zi ochiladi', async () => {
      const last = await prisma.dealPayment.findFirst({ where: { tenantId, dealId: deal.id }, orderBy: { id: 'desc' } });
      await dealPayments.remove({ tenantId, dealId: deal.id, paymentId: last.id });
      assert.deepStrictEqual(await months(), ['P', '-', '-', '-', '-', '-']);
    });

    await test('9. Qoldiqdan ortiq to\'lov rad etiladi', async () => {
      await assert.rejects(() => pay(99999999), /qoldiqdan ko'p/i);
    });

    await test('10. Hammasi to\'lansa — barcha oylar yopiladi, holat "yopilgan"', async () => {
      const d = await prisma.deal.findUnique({ where: { id: deal.id } });
      await pay(d.amount - d.paidAmount);
      assert.deepStrictEqual(await months(), ['P', 'P', 'P', 'P', 'P', 'P']);
      const inst = await prisma.installment.findMany({ where: { tenantId, dealId: deal.id } });
      const st = sched.status(await prisma.deal.findUnique({ where: { id: deal.id } }), inst, '2030-01-01');
      assert.strictEqual(st.closed, true);
      assert.strictEqual(st.overdueDays, 0);
    });
  } finally {
    await prisma.dealPayment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.installment.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.deal.deleteMany({ where: { tenantId, ...prisma.ALL_PERIODS } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + " ta nasiya testi yiqildi");
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
