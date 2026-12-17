// QUVUR demo ma'lumotlari: 5 quvur turi, 3 xomashyo, 3 diler (+1 chakana), 10 savdo (2 tasi nasiya).
// Xavfsizlik: quvur ma'lumoti bor bo'lsa to'xtaydi. Lokal bazani o'zi ochadi: `npm run seed:demo` (npm run dev to'xtatilgan bo'lsin).
// Mavjud bazaga (DATABASE_URL berilgan bo'lsa) ham ishlaydi. Faqat DEMO uchun — mijozga topshirishdan oldin ishlatilmaydi.
const { start } = require('./pg-embedded');
const { spawnSync } = require('child_process');
const path = require('path');

(async () => {
  let db = null;
  if (!process.env.DATABASE_URL) {
    db = await start();
    await db.ensureDb('selo');
    process.env.DATABASE_URL = process.env.DIRECT_URL = db.url('selo');
    process.env.DATABASE_SSL = 'false';
    const m = spawnSync(process.execPath, ['scripts/migrate-deploy.js'], { cwd: path.resolve(__dirname, '..'), stdio: 'inherit', env: process.env });
    if (m.status !== 0) throw new Error('migratsiya xato');
  }
  process.env.CLIENT_PLAN = process.env.CLIENT_PLAN || 'quvur';
  const prisma = require('../src/config/database');
  await require('../src/startup/initDb').initializeDatabase();
  const T = 1;
  if (await prisma.pipeProduct.count({ where: { tenantId: T } })) { console.log("Quvur ma'lumoti bor — demo qo'shilmadi."); await prisma.$disconnect(); if (db) await db.stop(); return; }

  const pipe = require('../src/services/pipe/production');
  const sales = require('../src/services/pipe/sales');
  const reports = require('../src/services/pipe/reports');
  const bot = require('../src/services/pipe/bot');
  const notify = require('../src/services/pipe/notify');
  const { ymd, addDays } = require('../src/services/pipe/util');
  notify.setTransport(async () => {}); // demo paytida Telegramga hech narsa ketmasin
  const admin = await prisma.user.findFirst({ where: { tenantId: T, role: 'admin' } });
  const actor = { id: admin && admin.id, email: admin && admin.email, fullName: 'Demo' };
  const today = ymd();
  const day = (n) => addDays(today, -n);
  const r100 = (n) => Math.round(n / 100) * 100;

  const raw = {};
  for (const [k, name, min] of [['pe100', 'PE100 granula', 500], ['pe80', 'PE80 granula', 500], ['dye', "Bo'yoq (masterbatch)", 30]]) raw[k] = await pipe.saveProduct(actor, T, { kind: 'RAW', name, unit: 'kg', minStock: min });
  await pipe.receiveRaw(actor, T, { productId: raw.pe100.id, qty: 3000, unitPrice: 11000, supplierName: 'Sibur Import', date: day(25) });
  await pipe.receiveRaw(actor, T, { productId: raw.pe100.id, qty: 2000, unitPrice: 12500, supplierName: 'Sibur Import', date: day(15) });
  await pipe.receiveRaw(actor, T, { productId: raw.pe80.id, qty: 2500, unitPrice: 10200, supplierName: 'Uz-Kor Gas', date: day(20) });
  await pipe.receiveRaw(actor, T, { productId: raw.dye.id, qty: 200, unitPrice: 25000, supplierName: 'Kolor MChJ', date: day(20) });

  const defs = [
    ['PE100 quvur 32mm PN10', 32, 2.0, 'PN10', 'pe100', 0.2, 0.005, 3000, 250],
    ['PE100 quvur 63mm PN10', 63, 3.8, 'PN10', 'pe100', 0.75, 0.01, 1500, 150],
    ['PE100 quvur 110mm PN10', 110, 6.6, 'PN10', 'pe100', 2.1, 0.02, 600, 100],
    ['PE100 quvur 160mm PN10', 160, 9.5, 'PN10', 'pe100', 4.4, 0.03, 300, 150],
    ['PE80 quvur 50mm PN6', 50, 2.4, 'PN6', 'pe80', 0.45, 0.008, 2000, 200],
  ];
  const pipes = [];
  for (const [name, d, w, pn, rk, kg, dye, qty, min] of defs) {
    let p = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name, unit: 'metr', diameterMm: d, wallMm: w, pressureClass: pn, minStock: min, retailPrice: 1 });
    await pipe.saveRecipe(actor, T, p.id, [{ rawId: raw[rk].id, qtyPerUnit: kg }, { rawId: raw.dye.id, qtyPerUnit: dye }]);
    const o = await pipe.produce(actor, T, { productId: p.id, qty, scrapPercent: 2.5, extraCost: Math.round(qty * 900), date: day(12), note: 'Demo partiya' });
    p = await pipe.saveProduct(actor, T, { kind: 'FINISHED', name, unit: 'metr', diameterMm: d, wallMm: w, pressureClass: pn, minStock: min, retailPrice: r100(o.unitCost * 1.42), dealerPrice: r100(o.unitCost * 1.22) }, p.id);
    pipes.push(p);
  }

  const mk = (name, phone, type, limit, debt = 0, debtDate = null) => prisma.client.create({ data: { tenantId: T, name, phone, clientType: type, creditLimit: limit, debt, debtDate } });
  const d1 = await mk('Ergash Qurilish Mollari', '901234567', 'DEALER', 30000000, 2000000, new Date(addDays(today, 20) + 'T00:00:00Z'));
  const d2 = await mk('Shahrisabz Santexnika', '915551234', 'DEALER', 20000000);
  const d3 = await mk('Qarshi Agro Suv', '937778899', 'DEALER', null);
  const ret = await mk('Chakana mijoz Aziz', '998887766', 'RETAIL', null);
  await prisma.pipeClientPrice.create({ data: { tenantId: T, clientId: d3.id, productId: pipes[0].id, price: r100(pipes[0].dealerPrice * 0.97) } });

  const sell = async (c, n, items, body) => {
    const s = await sales.createSale(actor, T, { clientId: c.id, items: items.map(([i, q]) => ({ productId: pipes[i].id, qty: q })), date: day(n), ...body });
    const at = new Date(day(n) + 'T12:00:00+05:00');
    await prisma.deal.update({ where: { id: s.dealId }, data: { createdAt: at, closedAt: at } });
    return s;
  };
  const price = async (c, i, q) => q * (await sales.resolvePrice(T, c, pipes[i]));
  const M = ['cash', 'card', 'transfer'];
  const full = [[d1, 10, [[0, 400], [1, 150]]], [d2, 9, [[2, 60]]], [ret, 8, [[0, 25]]], [d3, 7, [[4, 300]]], [d1, 6, [[3, 40]]], [d2, 5, [[1, 200], [4, 150]]], [ret, 4, [[1, 12]]], [d3, 3, [[0, 500]]]];
  for (const [i, [c, n, items]] of full.entries()) {
    let total = 0; for (const [pi, q] of items) total += await price(c, pi, q);
    await sell(c, n, items, { payments: [{ method: M[i % 3], amount: Math.round(total) }] });
  }
  await sell(d2, 11, [[3, 50]], { payments: [{ method: 'cash', amount: 1000000 }], dueDate: day(3) });                                // muddati o'tgan nasiya
  await sell(d3, 1, [[4, 400]], { payments: [{ method: 'transfer', amount: 500000 }], dueDate: addDays(today, 12) });                // muddati kelmagan nasiya
  await sales.payClient(actor, T, { clientId: d2.id, amount: 500000, method: 'card', date: day(1) });

  const cats = await reports.categories(T);
  const cat = (n) => cats.find((c) => c.name === n).id;
  await reports.addExpense(actor, T, { categoryId: cat('Transport'), amount: 850000, date: day(8), note: 'Yetkazib berish' });
  await reports.addExpense(actor, T, { categoryId: cat('Kommunal'), amount: 2400000, date: day(5), note: 'Elektr' });
  await reports.addExpense(actor, T, { categoryId: cat('Reklama/Target'), amount: 600000, date: day(3) });
  for (const name of ['Rustam aka', 'Dilshod', 'Sherzod']) await bot.saveEmployee(T, { name });

  console.log("Demo ma'lumot tayyor: 5 quvur turi, 3 xomashyo, 4 klient, 10 savdo (2 nasiya), 3 xarajat, 3 xodim.");
  await prisma.$disconnect();
  if (db) await db.stop();
})().catch((e) => { console.error(e); process.exit(1); });
