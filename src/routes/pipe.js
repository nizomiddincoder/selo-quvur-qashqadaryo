// QUVUR moduli API (/api/quvur): ombor, retsept, xomashyo kirimi, ishlab chiqarish, savdo, nasiya, SMS, davomat,
// xarajat, hisobot, import, sozlamalar. Hammasi admin uchun (rollar kengaytirilsa shu yerda ruxsat beriladi).
const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole } = require('../middleware/auth');
const production = require('../services/pipe/production');
const sales = require('../services/pipe/sales');
const reports = require('../services/pipe/reports');
const importer = require('../services/pipe/importer');
const smsSvc = require('../services/pipe/sms');
const bot = require('../services/pipe/bot');
const notifyLib = require('../services/pipe/notify');
const settings = require('../services/pipe/settings');
const sched = require('../services/nasiyaSchedule');
const { logAudit } = require('../middleware/auditLog');
const { PipeError, num, optNum, str, round2, ymd, dateStr, asDate, day } = require('../services/pipe/util');

const router = express.Router();
router.use(protect);
router.use(requireRole('admin'));
router.use(express.json({ limit: '15mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const T = (req) => req.user.tenantId;
const id = (req) => { const n = Number(req.params.id); if (!Number.isInteger(n)) throw new PipeError("Noto'g'ri identifikator"); return n; };
const lim = (req, d = 300) => Math.min(Number(req.query.limit) || d, 1000);
const A = (req) => ({ id: req.user.id, email: req.user.email, fullName: req.user.fullName });

// ===== Bosh sahifa ko'rsatkichlari =====
router.get('/dashboard', wrap(async (req, res) => {
  const t = T(req), today = ymd();
  const [d, m, debts, stock] = await Promise.all([reports.summary(t, { from: today, to: today }), reports.summary(t, {}), sales.debtors(t), reports.stockReport(t)]);
  res.json({ today: d.totals, month: m.totals, debt: { total: debts.total, overdueTotal: debts.overdueTotal, todayTotal: debts.todayTotal, overdueCount: debts.overdue.length }, lowStock: stock.rows.filter((x) => x.low), stockValue: stock.totalValue, series: m.series });
}));

// ===== Ombor / mahsulotlar =====
router.get('/products', wrap(async (req, res) => {
  const rows = await prisma.pipeProduct.findMany({ where: { tenantId: T(req), deletedAt: null, ...(req.query.kind ? { kind: req.query.kind } : {}) }, orderBy: [{ kind: 'desc' }, { name: 'asc' }], include: { recipe: { select: { id: true } } } });
  res.json({ products: rows.map(({ recipe, ...p }) => ({ ...p, hasRecipe: !!recipe })), totalValue: round2(rows.reduce((s, p) => s + p.stock * p.avgCost, 0)) });
}));
router.post('/products', wrap(async (req, res) => res.status(201).json(await production.saveProduct(A(req), T(req), req.body))));
router.put('/products/:id', wrap(async (req, res) => {
  const cur = await prisma.pipeProduct.findFirst({ where: { id: id(req), tenantId: T(req), deletedAt: null } });
  if (!cur) throw new PipeError('Mahsulot topilmadi', 404);
  res.json(await production.saveProduct(A(req), T(req), { ...req.body, kind: cur.kind }, cur.id)); // tur o'zgarmaydi
}));
router.delete('/products/:id', wrap(async (req, res) => { await production.deleteProduct(A(req), T(req), id(req)); res.json({ ok: true }); }));
router.post('/products/:id/adjust', wrap(async (req, res) => { await production.adjustStock(A(req), T(req), id(req), req.body.qty, req.body.unitCost, req.body.note); res.json({ ok: true }); }));
router.get('/movements', wrap(async (req, res) => res.json(await prisma.pipeStockMove.findMany({ where: { tenantId: T(req), ...(req.query.productId ? { productId: Number(req.query.productId) } : {}) }, orderBy: { id: 'desc' }, take: lim(req), include: { product: { select: { name: true, unit: true } } } }))));

// ===== Retsept =====
router.get('/recipes/:id', wrap(async (req, res) => res.json(await production.getRecipe(T(req), id(req)))));
router.put('/recipes/:id', wrap(async (req, res) => res.json(await production.saveRecipe(A(req), T(req), id(req), req.body.lines))));

// ===== Xomashyo kirimi =====
router.get('/suppliers', wrap(async (req, res) => res.json(await prisma.pipeSupplier.findMany({ where: { tenantId: T(req), deletedAt: null }, orderBy: { name: 'asc' } }))));
router.get('/receipts', wrap(async (req, res) => {
  const rows = await prisma.pipeReceipt.findMany({ where: { tenantId: T(req), deletedAt: null }, orderBy: [{ receiptDate: 'desc' }, { id: 'desc' }], take: lim(req), include: { product: { select: { name: true, unit: true } }, supplier: { select: { name: true } } } });
  res.json(rows.map((r) => ({ id: r.id, date: dateStr(r.receiptDate), product: r.product.name, unit: r.product.unit, supplier: r.supplier && r.supplier.name, qty: r.qty, unitPrice: r.unitPrice, total: r.total, note: r.note })));
}));
router.post('/receipts', wrap(async (req, res) => res.status(201).json(await production.receiveRaw(A(req), T(req), req.body))));
router.delete('/receipts/:id', wrap(async (req, res) => { await production.deleteReceipt(A(req), T(req), id(req)); res.json({ ok: true }); }));

// ===== Ishlab chiqarish =====
router.get('/production', wrap(async (req, res) => {
  const rows = await prisma.pipeProductionOrder.findMany({ where: { tenantId: T(req), deletedAt: null }, orderBy: [{ prodDate: 'desc' }, { id: 'desc' }], take: lim(req), include: { product: { select: { name: true, unit: true } }, items: { include: { raw: { select: { name: true, unit: true } } } } } });
  res.json(rows.map((o) => ({ id: o.id, date: dateStr(o.prodDate), product: o.product.name, unit: o.product.unit, qty: o.qty, scrapPercent: o.scrapPercent, extraCost: o.extraCost, rawCost: o.rawCost, totalCost: o.totalCost, unitCost: o.unitCost, note: o.note, items: o.items.map((i) => ({ name: i.raw.name, unit: i.raw.unit, qty: i.qty, unitCost: i.unitCost })) })));
}));
router.post('/production', wrap(async (req, res) => res.status(201).json(await production.produce(A(req), T(req), req.body))));
router.delete('/production/:id', wrap(async (req, res) => { await production.deleteOrder(A(req), T(req), id(req)); res.json({ ok: true }); }));

// ===== Narxlar =====
router.put('/prices/:id', wrap(async (req, res) => {
  const cur = await prisma.pipeProduct.findFirst({ where: { id: id(req), tenantId: T(req), kind: 'FINISHED', deletedAt: null } });
  if (!cur) throw new PipeError('Mahsulot topilmadi', 404);
  const retail = req.body.retailPrice === undefined ? cur.retailPrice : num(req.body.retailPrice, 'Chakana narx', { min: 0 });
  const dealer = req.body.dealerPrice === undefined ? cur.dealerPrice : optNum(req.body.dealerPrice, 'Diler narx', { min: 0 });
  await prisma.pipeProduct.update({ where: { id: cur.id }, data: { retailPrice: retail, dealerPrice: dealer } });
  logAudit('PipePrice.update', JSON.stringify({ id: cur.id, retail, dealer }), req.user.id, req.user.email).catch(() => {});
  res.json({ ok: true });
}));
router.get('/quote', wrap(async (req, res) => {
  const t = T(req);
  const client = req.query.clientId ? await prisma.client.findFirst({ where: { id: Number(req.query.clientId), tenantId: t } }) : null;
  const p = await prisma.pipeProduct.findFirst({ where: { id: Number(req.query.productId), tenantId: t, deletedAt: null } });
  if (!p) throw new PipeError('Mahsulot topilmadi', 404);
  res.json({ price: await sales.resolvePrice(t, client, p) });
}));

// ===== Klientlar: tur, limit, individual narx, karta =====
router.get('/clients', wrap(async (req, res) => {
  const t = T(req);
  const rows = await prisma.client.findMany({ where: { tenantId: t }, orderBy: { name: 'asc' }, select: { id: true, name: true, phone: true, clientType: true, creditLimit: true, debt: true }, take: 2000 });
  const d = await sales.debtors(t);
  const debt = new Map(d.all.map((x) => [x.clientId, x.debt]));
  res.json(rows.map((c) => ({ ...c, totalDebt: debt.get(c.id) || 0 })));
}));
router.post('/clients', wrap(async (req, res) => {
  const name = str(req.body.name, 'Ismi').replace(/\s+/g, ' ');
  const dup = await prisma.client.findFirst({ where: { tenantId: T(req), name: { equals: name, mode: 'insensitive' } } });
  if (dup) throw new PipeError('Bunday klient allaqachon bor');
  const c = await prisma.client.create({ data: { tenantId: T(req), name, phone: str(req.body.phone, 'Telefon', { required: false }), clientType: req.body.clientType === 'DEALER' ? 'DEALER' : 'RETAIL', creditLimit: optNum(req.body.creditLimit, 'Qarz limiti', { min: 0 }), debt: Math.round(optNum(req.body.openingDebt, "Boshlang'ich qarz", { min: 0 }) ?? 0), debtDate: req.body.openingDebtDue ? asDate(day(req.body.openingDebtDue)) : null } });
  logAudit('PipeClient.create', JSON.stringify({ id: c.id, name }), req.user.id, req.user.email).catch(() => {});
  res.status(201).json(c);
}));
router.put('/clients/:id/profile', wrap(async (req, res) => {
  const r = await prisma.client.updateMany({ where: { id: id(req), tenantId: T(req) }, data: { clientType: req.body.clientType === 'DEALER' ? 'DEALER' : 'RETAIL', creditLimit: optNum(req.body.creditLimit, 'Qarz limiti', { min: 0 }) } });
  if (!r.count) throw new PipeError('Klient topilmadi', 404);
  logAudit('PipeClient.update', JSON.stringify({ id: id(req), type: req.body.clientType, limit: req.body.creditLimit }), req.user.id, req.user.email).catch(() => {});
  res.json({ ok: true });
}));
router.put('/clients/:id/prices', wrap(async (req, res) => {
  const t = T(req), clientId = id(req), productId = Number(req.body.productId);
  const price = optNum(req.body.price, 'Narx', { min: 0 });
  if (price === null) await prisma.pipeClientPrice.deleteMany({ where: { tenantId: t, clientId, productId } });
  else await prisma.pipeClientPrice.upsert({ where: { clientId_productId: { clientId, productId } }, update: { price }, create: { tenantId: t, clientId, productId, price } });
  res.json({ ok: true });
}));
router.get('/clients/:id/card', wrap(async (req, res) => {
  const t = T(req), cid = id(req);
  const c = await prisma.client.findFirst({ where: { id: cid, tenantId: t }, select: { id: true, name: true, phone: true, clientType: true, creditLimit: true, debt: true, debtDate: true } });
  if (!c) throw new PipeError('Klient topilmadi', 404);
  const [prices, deals, sms] = await Promise.all([
    prisma.pipeClientPrice.findMany({ where: { tenantId: t, clientId: cid }, include: { product: { select: { name: true } } } }),
    prisma.deal.findMany({ where: { tenantId: t, clientId: cid, pipeLines: { some: {} } }, orderBy: { createdAt: 'desc' }, take: 100, include: { installments: { orderBy: { dueDate: 'asc' } }, payments: { orderBy: { paidAt: 'desc' } } } }),
    prisma.smsMessage.findMany({ where: { tenantId: t, clientId: cid }, orderBy: { id: 'desc' }, take: 20 }),
  ]);
  res.json({
    ...c, debtTotal: await sales.clientDebt(t, cid), prices: prices.map((p) => ({ productId: p.productId, name: p.product.name, price: p.price })),
    schedule: deals.flatMap((d) => d.installments.map((i) => ({ id: i.id, dealId: d.id, dueDate: dateStr(i.dueDate), amount: i.amount, paid: i.paidAmount, remaining: sched.leftOf(i) }))),
    sales: deals.map((d) => ({ id: d.id, date: ymd(d.createdAt), amount: d.amount, paid: d.paidAmount, status: d.status })),
    payments: deals.flatMap((d) => d.payments.filter((p) => p.amount > 0).map((p) => ({ id: p.id, dealId: d.id, date: ymd(p.paidAt), amount: p.amount, method: p.method, note: p.note }))).sort((a, b) => b.date.localeCompare(a.date)),
    sms,
  });
}));

// ===== Savdo, to'lov, qarzdorlar =====
router.get('/sales', wrap(async (req, res) => {
  const { f, t } = reports.range(req.query.from, req.query.to);
  const rows = await prisma.deal.findMany({ where: { tenantId: T(req), pipeLines: { some: {} }, createdAt: { gte: new Date(`${f}T00:00:00+05:00`), lte: new Date(`${t}T23:59:59+05:00`) } }, orderBy: { id: 'desc' }, take: lim(req), include: { client: { select: { name: true } }, pipeLines: { include: { product: { select: { name: true, unit: true } } } } } });
  res.json(rows.map((d) => ({ id: d.id, date: ymd(d.createdAt), client: d.client && d.client.name, status: d.status, total: d.amount, paid: d.paidAmount, debt: Math.max(0, round2(d.amount - d.paidAmount)), cost: d.costPrice, profit: round2(d.amount - d.costPrice), items: d.pipeLines.map((l) => `${l.product.name} × ${l.qty}`) })));
}));
router.post('/sales', wrap(async (req, res) => res.status(201).json(await sales.createSale(A(req), T(req), req.body))));
router.post('/sales/:id/cancel', wrap(async (req, res) => { await sales.cancelSale(A(req), T(req), id(req), req.body && req.body.reason); res.json({ ok: true }); }));
router.post('/payments', wrap(async (req, res) => res.status(201).json(await sales.payClient(A(req), T(req), req.body))));
router.get('/debtors', wrap(async (req, res) => res.json(await sales.debtors(T(req)))));

// ===== Xarajatlar =====
router.get('/expense-categories', wrap(async (req, res) => res.json(await reports.categories(T(req)))));
router.post('/expense-categories', wrap(async (req, res) => res.status(201).json(await reports.addCategory(A(req), T(req), req.body.name))));
router.get('/expenses', wrap(async (req, res) => res.json(await reports.listExpenses(T(req), req.query.from, req.query.to))));
router.post('/expenses', wrap(async (req, res) => res.status(201).json(await reports.addExpense(A(req), T(req), req.body))));

// ===== Xodimlar (tizimga kirmaydi) =====
router.get('/employees', wrap(async (req, res) => res.json((await prisma.user.findMany({ where: { tenantId: T(req), staffOnly: true, isActive: true }, orderBy: { fullName: 'asc' }, select: { id: true, fullName: true, phone: true, tgChatId: true, linkCode: true } })).map((u) => ({ id: u.id, name: u.fullName, phone: u.phone, linked: !!u.tgChatId, linkCode: u.linkCode })))));
router.post('/employees', wrap(async (req, res) => { const u = await bot.saveEmployee(T(req), req.body); res.status(201).json({ id: u.id, linkCode: u.linkCode }); }));
router.put('/employees/:id', wrap(async (req, res) => { await bot.saveEmployee(T(req), req.body, id(req)); res.json({ ok: true }); }));
router.delete('/employees/:id', wrap(async (req, res) => { await bot.removeEmployee(T(req), id(req)); res.json({ ok: true }); }));

// ===== Hisobotlar =====
router.get('/reports/summary', wrap(async (req, res) => res.json(await reports.summary(T(req), req.query))));
router.get('/reports/ranking', wrap(async (req, res) => res.json(await reports.ranking(T(req), req.query))));
router.get('/reports/stock', wrap(async (req, res) => res.json(await reports.stockReport(T(req)))));
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
router.get('/reports/export/:kind', wrap(async (req, res) => {
  res.set('Content-Type', XLSX_MIME).set('Content-Disposition', `attachment; filename="${req.params.kind}-${ymd()}.xlsx"`);
  res.send(await reports.exportReport(T(req), req.params.kind, req.query));
}));

// ===== Excel import =====
router.get('/import/:kind/template', wrap(async (req, res) => {
  res.set('Content-Type', XLSX_MIME).set('Content-Disposition', `attachment; filename="shablon-${req.params.kind}.xlsx"`);
  res.send(importer.template(req.params.kind));
}));
router.post('/import/:kind', wrap(async (req, res) => {
  const b64 = req.body && req.body.fileB64;
  if (!b64) throw new PipeError('Fayl yuborilmadi');
  const out = await importer.importFile(A(req), T(req), req.params.kind, Buffer.from(String(b64).split(',').pop(), 'base64'));
  res.status(out.ok ? 200 : 422).json(out);
}));

// ===== Sozlamalar, qabul qiluvchilar, SMS =====
router.get('/settings', wrap(async (req, res) => res.json({ settings: await settings.all(T(req)), events: notifyLib.EVENTS })));
router.put('/settings', wrap(async (req, res) => {
  const changed = [];
  for (const [k, v] of Object.entries(req.body || {})) if (await settings.set(T(req), k, v ?? '')) changed.push(k);
  logAudit('PipeSetting.update', JSON.stringify({ keys: changed }), req.user.id, req.user.email).catch(() => {});
  res.json({ ok: true, changed });
}));
router.post('/settings/test-telegram', wrap(async (req, res) => res.json({ sent: await notifyLib.notify(T(req), 'PAYMENT', `✅ Telegram ulanishi ishlayapti (${new Date().toLocaleString('uz')})`) })));
router.post('/settings/run-sms', wrap(async (req, res) => res.json(await smsSvc.runOverdueSms(T(req)))));
router.post('/settings/run-digest', wrap(async (req, res) => res.json({ sent: await smsSvc.sendOverdueDigest(T(req)) })));
router.get('/sms-log', wrap(async (req, res) => res.json(await prisma.smsMessage.findMany({ where: { tenantId: T(req), installmentId: { not: null } }, orderBy: { id: 'desc' }, take: lim(req, 200) }))));

const recData = (b) => ({ name: str(b.name, 'Nomi'), chatId: str(b.chatId, 'Chat ID'), role: b.role === 'ACCOUNTANT' ? 'ACCOUNTANT' : 'ADMIN', events: Array.isArray(b.events) ? b.events.join(',') : String(b.events || '') });
router.get('/recipients', wrap(async (req, res) => res.json(await prisma.pipeNotifyRecipient.findMany({ where: { tenantId: T(req), deletedAt: null }, orderBy: { id: 'asc' } }))));
router.post('/recipients', wrap(async (req, res) => res.status(201).json(await prisma.pipeNotifyRecipient.create({ data: { tenantId: T(req), ...recData(req.body) } }))));
router.put('/recipients/:id', wrap(async (req, res) => { await prisma.pipeNotifyRecipient.updateMany({ where: { id: id(req), tenantId: T(req) }, data: { ...recData(req.body), isActive: req.body.isActive !== false } }); res.json({ ok: true }); }));
router.delete('/recipients/:id', wrap(async (req, res) => { await prisma.pipeNotifyRecipient.updateMany({ where: { id: id(req), tenantId: T(req) }, data: { deletedAt: new Date() } }); res.json({ ok: true }); }));

// Xato javobi: Selo uslubida { message }, qo'shimcha details (masalan qarz limiti ogohlantirishi)
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (err && err.expose) return res.status(err.status || 400).json({ message: err.message, ...(err.details ? { details: err.details } : {}) });
  next(err);
});

module.exports = router;
