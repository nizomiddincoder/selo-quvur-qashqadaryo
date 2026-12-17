/**
 * QUVUR: savdo → qoldiq/tannarx/foyda → nasiya → to'lov → qarzdorlar → bekor qilish.
 * Savdo Selo sdelkasi (Deal) sifatida saqlanadi; to'lovlar daftari (DealPayment) va nasiya grafigi (Installment) Selo xizmatlari.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const pipe = require('../src/services/pipe/production');
const sales = require('../src/services/pipe/sales');
const notify = require('../src/services/pipe/notify');
const { ymd, addDays } = require('../src/services/pipe/util');

const T = 1;
const actor = { id: null, email: 'test@selo.local', fullName: 'Test Admin' };
const today = ymd();

async function run() {
  console.log('\n🧪 QUVUR: savdo, nasiya, to\'lov, foyda');
  await require('../src/startup/initDb').initializeDatabase(); // tenant 1, voronka (won/nasiya/lost bosqichlari)
  const sent = [];
  notify.setTransport(async (chatId, text) => { sent.push({ chatId, text }); });
  await prisma.pipeNotifyRecipient.deleteMany({ where: { tenantId: T } }); // oldingi testlar qoldig'i
  await prisma.pipeNotifyRecipient.createMany({ data: [
    { tenantId: T, name: 'Buxgalter', chatId: '111', events: 'PAYMENT,OVERDUE_DIGEST' },
    { tenantId: T, name: 'Egasi', chatId: '222', events: 'PAYMENT,LOW_STOCK,OVERDUE_DIGEST' },
  ] });

  // Tayyorgarlik: 500 m quvur, tannarx 25 480 (production testidagi kabi)
  const A = await pipe.saveProduct(actor, T, { kind: 'RAW', name: 'S-granula', unit: 'kg' });
  const B = await pipe.saveProduct(actor, T, { kind: 'RAW', name: 'S-boyoq', unit: 'kg' });
  await pipe.receiveRaw(actor, T, { productId: A.id, qty: 2000, unitPrice: 11000 });
  await pipe.receiveRaw(actor, T, { productId: B.id, qty: 100, unitPrice: 20000 });
  const Q = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name: 'S-quvur 110mm', unit: 'metr', retailPrice: 35000, dealerPrice: 30000, minStock: 400 });
  await pipe.saveRecipe(actor, T, Q.id, [{ rawId: A.id, qtyPerUnit: 2 }, { rawId: B.id, qtyPerUnit: 0.1 }]);
  await pipe.produce(actor, T, { productId: Q.id, qty: 500, scrapPercent: 2, extraCost: 500000 });
  const mk = (name, phone, extra = {}) => prisma.client.create({ data: { tenantId: T, name, phone, ...extra } });
  const D = await mk('Ali Diler', '901234567', { clientType: 'DEALER', creditLimit: 10000000 });
  const D2 = await mk('Vali Diler', '907654321', { clientType: 'DEALER' });
  const R = await mk('Chakana Karim', '935551122');
  await prisma.pipeClientPrice.create({ data: { tenantId: T, clientId: D2.id, productId: Q.id, price: 28500 } });
  const stockOf = async () => (await prisma.pipeProduct.findUnique({ where: { id: Q.id } })).stock;

  // 1. Narx tartibi: individual > diler > chakana
  const prod = await prisma.pipeProduct.findUnique({ where: { id: Q.id } });
  assert.strictEqual(await sales.resolvePrice(T, D, prod), 30000);
  assert.strictEqual(await sales.resolvePrice(T, R, prod), 35000);
  assert.strictEqual(await sales.resolvePrice(T, D2, prod), 28500);

  // 2. Nasiya savdo: avans 1 000 000, qolgan 5 000 000, muddat 2 kun oldin
  const due = addDays(today, -2);
  const s1 = await sales.createSale(actor, T, { clientId: D.id, items: [{ productId: Q.id, qty: 200 }], payments: [{ method: 'cash', amount: 1000000 }], dueDate: due });
  assert.deepStrictEqual([s1.total, s1.paid, s1.debt, s1.cost, s1.profit], [6000000, 1000000, 5000000, 5096000, 904000]); // 200 m * 25 480 = 5 096 000
  assert.strictEqual(await stockOf(), 300);
  const deal1 = await prisma.deal.findUnique({ where: { id: s1.dealId }, include: { stage: true, installments: true, payments: true, pipeLines: true } });
  assert.strictEqual(deal1.stage.kind, 'nasiya'); // Selo "Nasiya" sahifasida ko'rinadi
  assert.strictEqual(deal1.paidAmount, 1000000);
  assert.strictEqual(deal1.costPrice, 5096000);
  assert.deepStrictEqual(deal1.installments.map((i) => [i.amount, i.paid]), [[5000000, false]]);
  assert.strictEqual(deal1.pipeLines[0].unitCost, 25480);
  assert.strictEqual(await sales.clientDebt(T, D.id), 5000000);
  await new Promise((r) => setTimeout(r, 150));
  assert.strictEqual(sent.filter((m) => m.text.includes('Pul tushdi')).length, 2); // buxgalter + egasi
  const low = sent.filter((m) => m.text.includes('Qoldiq kam'));
  assert.strictEqual(low.length, 1); assert.strictEqual(low[0].chatId, '222'); // faqat LOW_STOCK belgilanganga

  // 3. Qarz limiti ogohlantirishi (409) va yetarsiz qoldiq
  await assert.rejects(() => sales.createSale(actor, T, { clientId: D.id, items: [{ productId: Q.id, qty: 200 }], payments: [] }),
    (e) => e.status === 409 && e.details && e.details.code === 'CREDIT_LIMIT');
  await assert.rejects(() => sales.createSale(actor, T, { clientId: D2.id, items: [{ productId: Q.id, qty: 99999 }], payments: [{ method: 'cash', amount: 1 }] }), /yetarli emas/);
  assert.strictEqual(await stockOf(), 300); // o'zgarmagan
  assert.strictEqual(await prisma.deal.count({ where: { tenantId: T, clientId: D2.id } }), 0); // yarim savdo qolmaydi

  // 4. Qarzdorlar: muddati o'tgan
  let d = await sales.debtors(T, today);
  assert.deepStrictEqual([d.total, d.overdueTotal, d.overdue.length, d.overdue[0].name], [5000000, 5000000, 1, 'Ali Diler']);

  // 5. Qisman to'lov: eng eski qarzdan yopiladi, Telegram
  sent.length = 0;
  await sales.payClient(actor, T, { clientId: D.id, amount: 2000000, method: 'transfer' });
  assert.strictEqual(await sales.clientDebt(T, D.id), 3000000);
  const inst = await prisma.installment.findMany({ where: { tenantId: T, dealId: s1.dealId } });
  assert.strictEqual(inst[0].paidAmount, 2000000); assert.strictEqual(inst[0].paid, false);
  await new Promise((r) => setTimeout(r, 100));
  const m = sent.filter((x) => x.chatId === '111');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].text.includes('Ali Diler') && m[0].text.includes('2 000 000') && m[0].text.includes("O'tkazma"));
  await assert.rejects(() => sales.payClient(actor, T, { clientId: D.id, amount: 9000000, method: 'cash' }), /oshib ketdi/);

  // 6. Foyda: sotuv - tannarx (savdoda qotgan)
  const agg = await prisma.pipeSaleLine.aggregate({ where: { tenantId: T, deal: { status: 'won' } }, _sum: { total: true, cost: true, profit: true } });
  assert.deepStrictEqual([agg._sum.total, agg._sum.cost, agg._sum.profit], [6000000, 5096000, 904000]);

  // 7. Grafik bo'yicha savdo + boshlang'ich qarz (Client.debt)
  const E = await mk('Eski qarzdor', '935550000', { clientType: 'DEALER', debt: 1200000, debtDate: new Date(addDays(today, 5) + 'T00:00:00Z') });
  const s2 = await sales.createSale(actor, T, { clientId: E.id, items: [{ productId: Q.id, qty: 100, price: 30000 }], payments: [],
    schedule: [{ dueDate: addDays(today, 10), amount: 1000000 }, { dueDate: addDays(today, 40), amount: 2000000 }] });
  assert.strictEqual(s2.debt, 3000000);
  assert.strictEqual(await sales.clientDebt(T, E.id), 4200000);
  await assert.rejects(() => sales.createSale(actor, T, { clientId: E.id, items: [{ productId: Q.id, qty: 1, price: 1000 }], schedule: [{ dueDate: addDays(today, 5), amount: 5 }] }), /teng bo'lishi/);
  // To'lov: avval grafikdagi eng eski muddat (10 kun), qolgani keyingi, oxirida boshlang'ich qarz
  await sales.payClient(actor, T, { clientId: E.id, amount: 1500000, method: 'cash' });
  const inst2 = await prisma.installment.findMany({ where: { tenantId: T, dealId: s2.dealId }, orderBy: { dueDate: 'asc' } });
  assert.deepStrictEqual(inst2.map((i) => i.paidAmount), [1000000, 500000]);
  await sales.payClient(actor, T, { clientId: E.id, amount: 2700000, method: 'card' }); // qolgan 1 500 000 (grafik) + 1 200 000 (boshlang'ich qarz)
  assert.strictEqual(await sales.clientDebt(T, E.id), 0);
  assert.strictEqual((await prisma.client.findUnique({ where: { id: E.id } })).debt, 0);

  // 8. Savdoni bekor qilish: qoldiq qaytadi, qarz yo'qoladi, soft delete (sdelka saqlanadi)
  const before = await stockOf();
  await sales.cancelSale(actor, T, s1.dealId, 'xato kiritilgan');
  assert.strictEqual(await stockOf(), before + 200);
  assert.strictEqual(await sales.clientDebt(T, D.id), 0);
  const gone = await prisma.deal.findUnique({ where: { id: s1.dealId }, include: { stage: true, payments: true } });
  assert.strictEqual(gone.status, 'lost'); assert.strictEqual(gone.stage.kind, 'lost'); // jismonan o'chmagan
  assert.strictEqual(gone.paidAmount, 0); // teskari yozuv bilan to'lov qaytarilgan
  assert.ok(gone.payments.some((p) => p.amount < 0));
  await assert.rejects(() => sales.cancelSale(actor, T, s1.dealId), /topilmadi/);
  d = await sales.debtors(T, today);
  assert.ok(!d.all.some((c) => c.name === 'Ali Diler'));

  // 9. Audit
  const logs = (await prisma.auditLogRaw.findMany({ where: { action: { startsWith: 'Pipe' } } })).map((l) => l.action);
  for (const a of ['PipeSale.create', 'PipeSale.cancel', 'PipeClient.pay']) assert.ok(logs.includes(a), `audit: ${a}`);

  console.log('✅ QUVUR savdo va nasiya testlari o\'tdi');
}

module.exports = run;
if (require.main === module) run().then(() => prisma.$disconnect()).catch((e) => { console.error(e); process.exit(1); });
