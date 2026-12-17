/**
 * QUVUR: xomashyo kirimi → ishlab chiqarish → o'rtacha vaznli tannarx.
 * Raqamlar qo'lda hisoblangan. Serversiz: servislar to'g'ridan-to'g'ri chaqiriladi (tenant 1).
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const pipe = require('../src/services/pipe/production');
const notify = require('../src/services/pipe/notify');

const T = 1;
const actor = { id: null, email: 'test@selo.local', fullName: 'Test Admin' };
const near = (a, b, eps = 0.011) => assert.ok(Math.abs(a - b) <= eps, `kutilgan ${b}, chiqqan ${a}`);

async function run() {
  console.log('\n🧪 QUVUR: ishlab chiqarish va tannarx');
  const sent = [];
  notify.setTransport(async (chatId, text) => { sent.push({ chatId, text }); });
  await prisma.pipeNotifyRecipient.create({ data: { tenantId: T, name: 'Egasi', chatId: '222', events: 'LOW_STOCK' } });

  // 1. Xomashyo kirimi: o'rtacha vaznli tannarx
  const A = await pipe.saveProduct(actor, T, { kind: 'RAW', name: 'PE100 granula', unit: 'kg' });
  const B = await pipe.saveProduct(actor, T, { kind: 'RAW', name: "Bo'yoq/qo'shimcha", unit: 'kg' });
  await pipe.receiveRaw(actor, T, { productId: A.id, qty: 1000, unitPrice: 10000, supplierName: "Ta'minotchi 1" });
  await pipe.receiveRaw(actor, T, { productId: A.id, qty: 1000, unitPrice: 12000, supplierName: "Ta'minotchi 1" });
  await pipe.receiveRaw(actor, T, { productId: B.id, qty: 100, unitPrice: 20000 });
  let a = await prisma.pipeProduct.findUnique({ where: { id: A.id } });
  assert.strictEqual(a.stock, 2000);
  assert.strictEqual(a.avgCost, 11000); // (1000*10000 + 1000*12000) / 2000
  assert.strictEqual(await prisma.pipeSupplier.count({ where: { tenantId: T } }), 1); // ta'minotchi qayta ishlatiladi

  // 2. Ishlab chiqarish: retsept, brak, qo'shimcha xarajat, partiya tannarxi
  const Q = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name: 'PE100 quvur 110mm', unit: 'metr', diameterMm: 110, wallMm: 6.6, pressureClass: 'PN10', retailPrice: 35000, dealerPrice: 30000, minStock: 400 });
  await pipe.saveRecipe(actor, T, Q.id, [{ rawId: A.id, qtyPerUnit: 2 }, { rawId: B.id, qtyPerUnit: 0.1 }]);
  const o = await pipe.produce(actor, T, { productId: Q.id, qty: 500, scrapPercent: 2, extraCost: 500000 });
  assert.strictEqual(o.rawCost, 12240000); // A: 1020 kg * 11000 + B: 51 kg * 20000
  assert.strictEqual(o.totalCost, 12740000);
  assert.strictEqual(o.unitCost, 25480);
  const get = (id) => prisma.pipeProduct.findUnique({ where: { id } });
  const q = await get(Q.id);
  assert.deepStrictEqual([q.stock, q.avgCost], [500, 25480]);
  assert.strictEqual((await get(A.id)).stock, 980);
  assert.strictEqual((await get(B.id)).stock, 49);

  // 3. Xomashyo yetmasa — rad etiladi, hech narsa o'zgarmaydi
  await assert.rejects(() => pipe.produce(actor, T, { productId: Q.id, qty: 100000 }), /yetarli emas/);
  assert.strictEqual((await get(A.id)).stock, 980);
  assert.strictEqual(await prisma.pipeProductionOrder.count({ where: { tenantId: T } }), 1); // yarim hujjat qolmaydi

  // 4. Retseptsiz mahsulot, dublikat nom
  const Z = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name: 'Retseptsiz quvur', retailPrice: 1000 });
  await assert.rejects(() => pipe.produce(actor, T, { productId: Z.id, qty: 1 }), /retsept/);
  await assert.rejects(() => pipe.saveProduct(actor, T, { kind: 'RAW', name: '  pe100   GRANULA ' }), /allaqachon/);

  // 5. Xomashyo narxi o'zgarsa yangi partiya tannarxi qayta hisoblanadi
  await pipe.receiveRaw(actor, T, { productId: A.id, qty: 500, unitPrice: 14000 });
  near((await get(A.id)).avgCost, 12013.51); // (980*11000 + 500*14000) / 1480
  const o2 = await pipe.produce(actor, T, { productId: Q.id, qty: 100 });
  near(o2.unitCost, 26027.02, 0.02); // (200*12013.51 + 10*20000) / 100
  near((await get(Q.id)).avgCost, 25571.17, 0.02); // (500*25480 + 100*26027.02) / 600
  assert.strictEqual((await prisma.pipeProductionOrder.findUnique({ where: { id: o.id } })).unitCost, 25480); // eski partiya o'zgarmaydi

  // 6. Kam qoldiq: Telegram faqat LOW_STOCK belgilanganlarga, bir marta
  await pipe.adjustStock(actor, T, Q.id, 300, undefined, 'sinov');
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(sent.filter((m) => m.text.includes('Qoldiq kam')).length, 1);
  await pipe.adjustStock(actor, T, Q.id, 250, undefined, 'sinov');
  assert.strictEqual(sent.filter((m) => m.text.includes('Qoldiq kam')).length, 1); // qayta ketmaydi
  await pipe.adjustStock(actor, T, Q.id, 600);
  await pipe.adjustStock(actor, T, Q.id, 100);
  assert.strictEqual(sent.filter((m) => m.text.includes('Qoldiq kam')).length, 2); // tiklanib yana tushsa — yana ogohlantiradi

  // 7. Hujjatni bekor qilish (soft delete): xomashyo qaytadi, tayyor mahsulot chiqadi
  await pipe.adjustStock(actor, T, Q.id, 600);
  const beforeA = (await get(A.id)).stock;
  await pipe.deleteOrder(actor, T, o2.id);
  assert.strictEqual((await get(Q.id)).stock, 500);
  near((await get(A.id)).stock, beforeA + 200);
  assert.ok((await prisma.pipeProductionOrder.findUnique({ where: { id: o2.id } })).deletedAt); // jismonan o'chmagan
  await assert.rejects(() => pipe.deleteOrder(actor, T, o2.id), /topilmadi/);

  // 8. Kirimni bekor qilish: qoldiqdan kam bo'lsa rad etiladi
  const rc = await prisma.pipeReceipt.findFirst({ where: { tenantId: T, productId: B.id } });
  await pipe.produce(actor, T, { productId: Q.id, qty: 400 }); // B ni ishlatadi
  await assert.rejects(() => pipe.deleteReceipt(actor, T, rc.id), /yetarli emas/);

  // 9. Audit yozilgan
  const logs = await prisma.auditLogRaw.findMany({ where: { action: { startsWith: 'Pipe' } } });
  assert.ok(logs.some((l) => l.action === 'PipeProductionOrder.create') && logs.some((l) => l.action === 'PipeReceipt.create'));

  console.log('✅ QUVUR ishlab chiqarish testlari o\'tdi');
}

module.exports = run;
if (require.main === module) run().then(() => prisma.$disconnect()).catch((e) => { console.error(e); process.exit(1); });
