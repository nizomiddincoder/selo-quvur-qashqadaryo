// QUVUR: xarajatlar, hisobotlar, analitika, Excel. Sof foyda = savdo foydasi (sotuv - tannarx) - xarajatlar.
const XLSX = require('xlsx');
const prisma = require('../../config/database');
const { logAudit } = require('../../middleware/auditLog');
const sales = require('./sales');
const { round2, PipeError, num, str, day, ymd, dateStr, pad } = require('./util');

const audit = (actor, action, entity, id, details) =>
  logAudit(`${entity}.${action}`, JSON.stringify({ id, ...(details || {}) }), actor && actor.id, actor && (actor.email || actor.name)).catch(() => {});

const DEFAULT_CATEGORIES = ['Transport', 'Reklama/Target', 'Ofis mayda xarajatlari', 'Kommunal', 'Boshqa'];
const startOf = (s) => new Date(`${s}T00:00:00+05:00`); // Toshkent kuni boshi
const endOf = (s) => new Date(`${s}T23:59:59.999+05:00`);

// ---- Xarajat kategoriyalari (admin yangisini qo'sha oladi) --------------------------
async function categories(tenantId) {
  let rows = await prisma.pipeExpenseCategory.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' } });
  if (!rows.length) {
    await prisma.pipeExpenseCategory.createMany({ data: DEFAULT_CATEGORIES.map((name) => ({ tenantId, name })), skipDuplicates: true });
    rows = await prisma.pipeExpenseCategory.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' } });
  }
  return rows;
}
async function addCategory(actor, tenantId, name) {
  const n = str(name, 'Kategoriya nomi');
  const ex = await prisma.pipeExpenseCategory.findFirst({ where: { tenantId, name: { equals: n, mode: 'insensitive' } } });
  if (ex && !ex.deletedAt) throw new PipeError('Bunday kategoriya mavjud');
  const row = ex ? await prisma.pipeExpenseCategory.update({ where: { id: ex.id }, data: { deletedAt: null } }) : await prisma.pipeExpenseCategory.create({ data: { tenantId, name: n } });
  await audit(actor, 'create', 'PipeExpenseCategory', row.id, { name: n });
  return row;
}
async function addExpense(actor, tenantId, data) {
  const cat = (await categories(tenantId)).find((c) => c.id === Number(data.categoryId));
  if (!cat) throw new PipeError('Kategoriya topilmadi', 404);
  const amount = Math.round(num(data.amount, 'Summa', { min: 0, allowZero: false }));
  const e = await prisma.expense.create({ data: { tenantId, description: str(data.note, 'Izoh', { required: false }) || cat.name, amount, category: cat.name, date: startOf(day(data.date)), createdById: actor && actor.id ? actor.id : null } });
  await audit(actor, 'create', 'Expense', e.id, { category: cat.name, amount });
  return e;
}
async function listExpenses(tenantId, from, to) {
  const { f, t } = range(from, to);
  const rows = await prisma.expense.findMany({ where: { tenantId, date: { gte: startOf(f), lte: endOf(t) } }, orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1000 });
  return rows.map((r) => ({ id: r.id, date: ymd(r.date), amount: r.amount, category: r.category, note: r.description }));
}

function range(from, to) {
  const now = new Date();
  const t = to ? day(to, 'Tugash sanasi') : ymd(now);
  const f = from ? day(from, 'Boshlanish sanasi') : `${t.slice(0, 7)}-01`;
  return { f, t };
}
function bucketKey(d, group) {
  if (group === 'month') return d.slice(0, 7);
  if (group === 'week') { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); }
  return d;
}

// ---- Davr bo'yicha savdo, tannarx, xarajat, sof foyda ------------------------------------
async function summary(tenantId, { from, to, group = 'day' } = {}) {
  const { f, t } = range(from, to);
  const lines = await prisma.pipeSaleLine.findMany({
    where: { tenantId, deal: { status: 'won', createdAt: { gte: startOf(f), lte: endOf(t) } } },
    select: { total: true, cost: true, profit: true, deal: { select: { createdAt: true, amount: true, paidAmount: true } } },
  });
  const [exps, pays] = await Promise.all([
    prisma.expense.findMany({ where: { tenantId, date: { gte: startOf(f), lte: endOf(t) } }, select: { amount: true, category: true, date: true } }),
    prisma.dealPayment.findMany({ where: { tenantId, paidAt: { gte: startOf(f), lte: endOf(t) }, deal: { pipeLines: { some: {} } } }, select: { amount: true, method: true } }),
  ]);
  const totals = { sales: 0, cost: 0, grossProfit: 0, expenses: 0, netProfit: 0, received: 0, salesCount: 0 };
  const buckets = new Map();
  const b = (k) => buckets.get(k) || buckets.set(k, { period: k, sales: 0, cost: 0, grossProfit: 0, expenses: 0, netProfit: 0 }).get(k);
  const deals = new Set();
  for (const l of lines) {
    totals.sales += l.total; totals.cost += l.cost; totals.grossProfit += l.profit;
    const x = b(bucketKey(ymd(l.deal.createdAt), group)); x.sales += l.total; x.cost += l.cost; x.grossProfit += l.profit;
  }
  const dealIds = await prisma.deal.count({ where: { tenantId, status: 'won', pipeLines: { some: {} }, createdAt: { gte: startOf(f), lte: endOf(t) } } });
  totals.salesCount = dealIds; void deals;
  const byCat = new Map();
  for (const e of exps) { totals.expenses += e.amount; b(bucketKey(ymd(e.date), group)).expenses += e.amount; byCat.set(e.category, (byCat.get(e.category) || 0) + e.amount); }
  const byMethod = { cash: 0, card: 0, transfer: 0 };
  for (const p of pays) { totals.received += p.amount; byMethod[p.method || 'other'] = (byMethod[p.method || 'other'] || 0) + p.amount; }
  totals.netProfit = totals.grossProfit - totals.expenses;
  const r = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v]));
  return {
    from: f, to: t, totals: r(totals), byMethod: r(byMethod),
    expensesByCategory: [...byCat].map(([name, amount]) => ({ name, amount: round2(amount) })).sort((a, c) => c.amount - a.amount),
    series: [...buckets.values()].map((x) => r({ ...x, netProfit: x.grossProfit - x.expenses })).sort((a, c) => a.period.localeCompare(c.period)),
  };
}

// Eng foydali / foydasiz klient va mahsulotlar
async function ranking(tenantId, { from, to } = {}) {
  const { f, t } = range(from, to);
  const lines = await prisma.pipeSaleLine.findMany({
    where: { tenantId, deal: { status: 'won', createdAt: { gte: startOf(f), lte: endOf(t) } } },
    select: { qty: true, total: true, profit: true, product: { select: { id: true, name: true, unit: true } }, deal: { select: { client: { select: { id: true, name: true } } } } },
  });
  const cust = new Map(), prod = new Map();
  for (const l of lines) {
    const c = l.deal.client || { id: 0, name: 'Nomsiz' };
    const x = cust.get(c.id) || { clientId: c.id, name: c.name, sales: 0, profit: 0 }; x.sales += l.total; x.profit += l.profit; cust.set(c.id, x);
    const y = prod.get(l.product.id) || { productId: l.product.id, name: l.product.name, unit: l.product.unit, qty: 0, sales: 0, profit: 0 }; y.qty += l.qty; y.sales += l.total; y.profit += l.profit; prod.set(l.product.id, y);
  }
  const fin = (m) => [...m.values()].map((x) => ({ ...x, sales: round2(x.sales), profit: round2(x.profit), ...(x.qty !== undefined ? { qty: round2(x.qty) } : {}) })).sort((a, b) => b.profit - a.profit);
  const customers = fin(cust), products = fin(prod);
  return { customers, products, topCustomers: customers.slice(0, 10), worstCustomers: [...customers].reverse().slice(0, 10), topProducts: products.slice(0, 10), worstProducts: [...products].reverse().slice(0, 10) };
}

// Ombor qoldig'i (miqdor va summa)
async function stockReport(tenantId) {
  const ps = await prisma.pipeProduct.findMany({ where: { tenantId, deletedAt: null }, orderBy: [{ kind: 'desc' }, { name: 'asc' }] });
  const rows = ps.map((p) => ({
    id: p.id, name: p.name, kind: p.kind, warehouse: p.kind === 'RAW' ? 'Xomashyo ombori' : 'Tayyor mahsulot ombori', unit: p.unit,
    stock: p.stock, avgCost: p.avgCost, value: round2(p.stock * p.avgCost), minStock: p.minStock, low: p.minStock > 0 && p.stock <= p.minStock,
  }));
  return { rows, totalValue: round2(rows.reduce((s, r) => s + r.value, 0)) };
}

// ---- Excel ---------------------------------------------------------------------------------
function workbook(sheets) {
  const wb = XLSX.utils.book_new();
  for (const sh of sheets) {
    const ws = XLSX.utils.json_to_sheet(sh.rows.map((r) => Object.fromEntries(sh.columns.map((c) => [c.header, r[c.key]]))), { header: sh.columns.map((c) => c.header) });
    ws['!cols'] = sh.columns.map((c) => ({ wch: c.width || 18 }));
    XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

async function exportReport(tenantId, kind, query = {}) {
  if (kind === 'summary') {
    const s = await summary(tenantId, query);
    return workbook([
      { name: 'Davr', columns: [{ header: 'Davr', key: 'period' }, { header: 'Savdo', key: 'sales' }, { header: 'Tannarx', key: 'cost' }, { header: 'Yalpi foyda', key: 'grossProfit' }, { header: 'Xarajat', key: 'expenses' }, { header: 'Sof foyda', key: 'netProfit' }], rows: s.series },
      { name: 'Xarajatlar', columns: [{ header: 'Kategoriya', key: 'name', width: 28 }, { header: 'Summa', key: 'amount' }], rows: s.expensesByCategory },
    ]);
  }
  if (kind === 'stock') {
    const s = await stockReport(tenantId);
    return workbook([{ name: 'Ombor', columns: [{ header: 'Nomi', key: 'name', width: 30 }, { header: 'Ombor', key: 'warehouse', width: 24 }, { header: 'Birlik', key: 'unit' }, { header: 'Qoldiq', key: 'stock' }, { header: "O'rtacha tannarx", key: 'avgCost' }, { header: 'Summa', key: 'value' }, { header: 'Minimal', key: 'minStock' }], rows: s.rows }]);
  }
  if (kind === 'debtors') {
    const d = await sales.debtors(tenantId);
    return workbook([{ name: 'Qarzdorlar', columns: [{ header: 'Klient', key: 'name', width: 28 }, { header: 'Telefon', key: 'phone', width: 16 }, { header: 'Jami qarz', key: 'debt' }, { header: "Muddati o'tgan", key: 'overdue' }, { header: 'Bugun', key: 'dueToday' }, { header: 'Eng yaqin muddat', key: 'nextDue' }], rows: d.all }]);
  }
  if (kind === 'ranking') {
    const r = await ranking(tenantId, query);
    return workbook([
      { name: 'Klientlar', columns: [{ header: 'Klient', key: 'name', width: 28 }, { header: 'Savdo', key: 'sales' }, { header: 'Foyda', key: 'profit' }], rows: r.customers },
      { name: 'Mahsulotlar', columns: [{ header: 'Mahsulot', key: 'name', width: 30 }, { header: 'Miqdor', key: 'qty' }, { header: 'Savdo', key: 'sales' }, { header: 'Foyda', key: 'profit' }], rows: r.products },
    ]);
  }
  throw new PipeError("Noma'lum hisobot turi", 404);
}

module.exports = { categories, addCategory, addExpense, listExpenses, summary, ranking, stockReport, exportReport, workbook, range, dateStr, pad };
