/**
 * QUVUR: muddati o'tgan nasiya SMS'i (bir marta, matn sozlamadan), kunlik dayjest, Telegram bot davomati.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const pipe = require('../src/services/pipe/production');
const sales = require('../src/services/pipe/sales');
const sms = require('../src/services/pipe/sms');
const bot = require('../src/services/pipe/bot');
const settings = require('../src/services/pipe/settings');
const notify = require('../src/services/pipe/notify');
const { ymd, addDays } = require('../src/services/pipe/util');

const T = 1;
const actor = { id: null, email: 'test@selo.local', fullName: 'Test Admin' };
const today = ymd();

async function run() {
  console.log('\n🧪 QUVUR: SMS, dayjest, bot davomati');
  await require('../src/startup/initDb').initializeDatabase();
  const tg = [], smsSent = [];
  notify.setTransport(async (chatId, text) => { tg.push({ chatId, text }); });
  sms.setProvider({ name: 'test', send: async (phone, text) => { smsSent.push({ phone, text }); return { id: 'x1' }; } });
  await prisma.pipeNotifyRecipient.deleteMany({ where: { tenantId: T } }); // oldingi testlar qoldig'i
  await prisma.pipeNotifyRecipient.create({ data: { tenantId: T, name: 'Buxgalter', chatId: '111', events: 'OVERDUE_DIGEST' } });

  const A = await pipe.saveProduct(actor, T, { kind: 'RAW', name: 'N-granula', unit: 'kg' });
  await pipe.receiveRaw(actor, T, { productId: A.id, qty: 1000, unitPrice: 10000 });
  const Q = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name: 'N-quvur', retailPrice: 30000, dealerPrice: 30000 });
  await pipe.saveRecipe(actor, T, Q.id, [{ rawId: A.id, qtyPerUnit: 1 }]);
  await pipe.produce(actor, T, { productId: Q.id, qty: 100 });
  const C = await prisma.client.create({ data: { tenantId: T, name: 'Ali Diler', phone: '901234567', clientType: 'DEALER' } });
  await prisma.pipeSetting.deleteMany({ where: { tenantId: T } });
  await settings.set(T, 'company_name', 'Selo Quvur');

  // 1. SMS o'chiq bo'lsa yuborilmaydi
  const due = addDays(today, -2);
  await sales.createSale(actor, T, { clientId: C.id, items: [{ productId: Q.id, qty: 50 }], payments: [{ method: 'cash', amount: 500000 }], dueDate: due });
  assert.strictEqual((await sms.runOverdueSms(T, today)).skipped, true);
  assert.strictEqual(smsSent.length, 0);

  // 2. Yoqilgach: matn to'g'ri, bir marta, tarixda
  await settings.set(T, 'sms_enabled', 'true');
  const r1 = await sms.runOverdueSms(T, today);
  assert.strictEqual(r1.sent, 1);
  assert.strictEqual(smsSent[0].phone, '998901234567');
  assert.strictEqual(smsSent[0].text, `Hurmatli Ali Diler, 1 000 000 so'm to'lov muddati ${due} da o'tdi. Iltimos, to'lovni amalga oshiring. Selo Quvur`);
  assert.strictEqual((await sms.runOverdueSms(T, today)).sent, 0); // qayta yuborilmaydi
  const log = await prisma.smsMessage.findMany({ where: { tenantId: T } });
  assert.deepStrictEqual([log.length, log[0].status], [1, 'sent']);

  // 3. Muddat kelmagan / to'langan bo'lsa SMS yo'q
  assert.strictEqual((await sms.runOverdueSms(T, addDays(due, 0))).sent, 0); // faqat 1 kun o'tgach (sozlama: 1)
  await prisma.installment.updateMany({ where: { tenantId: T }, data: { smsSentAt: null } });
  await sales.payClient(actor, T, { clientId: C.id, amount: 1000000, method: 'cash' });
  assert.strictEqual((await sms.runOverdueSms(T, today)).sent, 0);

  // 4. Xato holati tarixga yoziladi (telefon yo'q)
  const C2 = await prisma.client.create({ data: { tenantId: T, name: 'Telefonsiz', clientType: 'DEALER' } });
  await sales.createSale(actor, T, { clientId: C2.id, items: [{ productId: Q.id, qty: 10 }], payments: [], dueDate: due });
  const r2 = await sms.runOverdueSms(T, today);
  assert.deepStrictEqual([r2.sent, r2.failed], [0, 1]);
  assert.strictEqual((await prisma.smsMessage.findMany({ where: { tenantId: T, status: 'failed' } })).length, 1);

  // 5. Kunlik dayjest
  tg.length = 0;
  await sms.sendOverdueDigest(T, today);
  assert.strictEqual(tg.length, 1);
  assert.ok(tg[0].text.includes('Telefonsiz') && tg[0].text.includes('300 000'));

  // 6. Bot: xodimni ulash, Keldim/Ketdim -> Selo davomat yozuvi
  const emp = await bot.saveEmployee(T, { name: 'Bot xodim', phone: '901112233' });
  assert.ok(emp.staffOnly && emp.linkCode);
  tg.length = 0;
  await bot.handleMessage(T, { chat: { id: 777 }, text: '/start ' + emp.linkCode });
  assert.ok(tg[0].text.includes('Ulandingiz'));
  await bot.handleMessage(T, { chat: { id: 777 }, text: '✅ Keldim' });
  assert.ok(tg.at(-1).text.includes('Keldingiz'));
  await bot.handleMessage(T, { chat: { id: 777 }, text: '✅ Keldim' });
  assert.ok(tg.at(-1).text.includes('allaqachon'));
  await bot.handleMessage(T, { chat: { id: 777 }, text: '🚪 Ketdim' });
  assert.ok(tg.at(-1).text.includes('Ketdingiz'));
  const rec = await prisma.attendanceRecord.findFirst({ where: { tenantId: T, userId: emp.id, date: today } });
  assert.ok(rec.checkIn && rec.checkOut);
  await bot.handleMessage(T, { chat: { id: 999 }, text: 'Keldim' });
  assert.ok(tg.at(-1).text.includes('ulanmagansiz'));

  // 7. Lokatsiya tekshiruvi (yoqilganda)
  await prisma.attendanceRecord.deleteMany({ where: { tenantId: T, userId: emp.id } });
  for (const [k, v] of [['geo_enabled', 'true'], ['geo_lat', '38.86'], ['geo_lng', '65.79'], ['geo_radius_m', '100']]) await settings.set(T, k, v);
  await bot.handleMessage(T, { chat: { id: 777 }, text: 'Keldim' });
  assert.ok(tg.at(-1).text.includes('Lokatsiya'));
  await bot.handleMessage(T, { chat: { id: 777 }, location: { latitude: 38.9, longitude: 65.9 } });
  assert.ok(tg.at(-1).text.includes('uzoqdasiz'));
  await bot.handleMessage(T, { chat: { id: 777 }, text: 'Keldim' });
  await bot.handleMessage(T, { chat: { id: 777 }, location: { latitude: 38.8601, longitude: 65.7901 } });
  assert.ok(tg.at(-1).text.includes('Keldingiz'));
  await settings.set(T, 'geo_enabled', 'false');

  // 8. Xodim o'chirilsa (soft): davomat tarixi qoladi, bot ishlamaydi
  await bot.removeEmployee(T, emp.id);
  assert.ok(await prisma.attendanceRecord.count({ where: { tenantId: T, userId: emp.id } }));
  await bot.handleMessage(T, { chat: { id: 777 }, text: 'Ketdim' });
  assert.ok(tg.at(-1).text.includes('ulanmagansiz'));

  console.log("✅ QUVUR SMS va bot testlari o'tdi");
}

module.exports = run;
if (require.main === module) run().then(() => prisma.$disconnect()).catch((e) => { console.error(e); process.exit(1); });
