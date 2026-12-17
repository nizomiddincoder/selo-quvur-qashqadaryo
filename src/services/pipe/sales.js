// QUVUR: savdo, nasiya, to'lov, qarzdorlar. Savdo bir marta kiritiladi — qolgani avtomatik:
// qoldiq (PipeProduct), tannarx/foyda (PipeSaleLine), kassa (DealPayment), nasiya (Installment), mijoz qarzi.
// Savdo Selo'ning sdelkasi (Deal) sifatida saqlanadi — Tahlil, Nasiya, Tarix sahifalari o'zgarishsiz ishlayveradi.
const prisma = require('../../config/database');
const { logAudit } = require('../../middleware/auditLog');
const sched = require('../nasiyaSchedule');
const dealPayments = require('../dealPayments');
const { applyMove } = require('./production');
const { checkLowStock, notifyPayment } = require('./notify');
const { round2, PipeError, num, str, day, addDays, asDate, dateStr, fmtMoney, ymd } = require('./util');

const METHODS = ['cash', 'card', 'transfer']; // Selo DealPayment.method kalitlari
const TX = { timeout: 30000, maxWait: 10000 };
const EPS = 0.5;

const audit = (actor, action, entity, id, details) =>
  logAudit(`${entity}.${action}`, JSON.stringify({ id, ...(details || {}) }), actor && actor.id, actor && (actor.email || actor.name)).catch(() => {});

// ---- Narx: individual > diler narx > chakana ------------------------------------
async function resolvePrice(tenantId, client, product, db = prisma) {
  if (client) {
    const cp = await db.pipeClientPrice.findFirst({ where: { tenantId, clientId: client.id, productId: product.id } });
    if (cp) return cp.price;
    if (client.clientType === 'DEALER' && product.dealerPrice != null) return product.dealerPrice;
  }
  return product.retailPrice > 0 ? product.retailPrice : null;
}

// ---- Qarz ----------------------------------------------------------------------------
// Mijoz qarzi = quvur savdolari qoldig'i + qo'lda kiritilgan (boshlang'ich) qarz (Client.debt)
async function clientDebt(tenantId, clientId, db = prisma) {
  const deals = await db.deal.findMany({ where: { tenantId, clientId, status: 'won', pipeLines: { some: {} } }, select: { amount: true, paidAmount: true } });
  const fromSales = deals.reduce((s, d) => s + Math.max(0, d.amount - d.paidAmount), 0);
  const c = await db.client.findFirst({ where: { id: clientId, tenantId }, select: { debt: true } });
  return round2(fromSales + (c ? Math.max(0, c.debt || 0) : 0));
}

async function stageFor(tx, tenantId, kind) {
  const pl = await tx.pipeline.findFirst({ where: { tenantId, isDefault: true }, orderBy: { id: 'asc' } })
    || await tx.pipeline.findFirst({ where: { tenantId }, orderBy: { id: 'asc' } });
  if (!pl) throw new PipeError("Savdo voronkasi topilmadi (Sozlamalar → Voronka)", 500);
  const stages = await tx.pipelineStage.findMany({ where: { tenantId, pipelineId: pl.id } });
  const st = stages.find((s) => s.kind === kind) || stages.find((s) => (kind === 'nasiya' ? s.isWon : s.isWon && s.kind !== 'nasiya' && s.kind !== 'debtor'));
  if (!st) throw new PipeError(`Voronkada "${kind}" bosqichi yo'q`, 500);
  return { pipelineId: pl.id, stageId: st.id };
}

function parsePayments(list, total) {
  const pays = (Array.isArray(list) ? list : []).map((p) => ({ method: p.method, amount: Math.round(Number(p.amount)) })).filter((p) => p.amount > 0);
  for (const p of pays) if (!METHODS.includes(p.method)) throw new PipeError("To'lov turi noto'g'ri (cash, card, transfer)");
  const paid = pays.reduce((s, p) => s + p.amount, 0);
  if (paid > total + EPS) throw new PipeError("To'lov summasi savdo summasidan oshib ketdi");
  return { pays, paid, debt: round2(total - paid) };
}

const DEFAULT_CREDIT_DAYS = 15; // nasiya muddati: sana kiritilmasa savdodan 15 kun keyin

// ---- Savdo ----------------------------------------------------------------------------
async function createSale(actor, tenantId, data) {
  const clientId = Number(data.clientId);
  const client = clientId ? await prisma.client.findFirst({ where: { id: clientId, tenantId } }) : null;
  if (!client) throw new PipeError('Klient tanlanishi shart', 400);
  if (!Array.isArray(data.items) || !data.items.length) throw new PipeError("Savdoda kamida bitta mahsulot bo'lishi kerak");
  const saleDay = day(data.date);

  const out = await prisma.$transaction(async (tx) => {
    // Qatorlar: narx va qoldiq
    const lines = [];
    for (const it of data.items) {
      const productId = Number(it.productId);
      const p = await tx.pipeProduct.findFirst({ where: { id: productId, tenantId, kind: 'FINISHED', deletedAt: null } });
      if (!p) throw new PipeError(`Tayyor mahsulot topilmadi (id ${it.productId})`);
      const qty = num(it.qty, `"${p.name}" miqdori`, { min: 0, allowZero: false });
      const price = it.price === '' || it.price == null ? await resolvePrice(tenantId, client, p, tx) : num(it.price, 'Narx', { min: 0 });
      if (price === null) throw new PipeError(`"${p.name}" uchun narx belgilanmagan`);
      lines.push({ p, qty, price });
    }
    const total = round2(lines.reduce((s, l) => s + l.qty * l.price, 0));
    const { pays, paid, debt } = parsePayments(data.payments, total);

    // Nasiya grafigi
    let schedule = [];
    if (debt > EPS) {
      if (Array.isArray(data.schedule) && data.schedule.length) {
        schedule = data.schedule.map((s) => ({ due: day(s.dueDate, "To'lov sanasi"), amount: Math.round(Number(s.amount)) }));
        if (schedule.some((s) => !(s.amount > 0))) throw new PipeError("Grafik summalari noto'g'ri");
        const sum = schedule.reduce((a, s) => a + s.amount, 0);
        if (Math.abs(sum - debt) > EPS) throw new PipeError(`Grafik summasi (${fmtMoney(sum)}) qarz summasiga (${fmtMoney(debt)}) teng bo'lishi kerak`);
      } else {
        schedule = [{ due: data.dueDate ? day(data.dueDate, "To'lov sanasi") : addDays(saleDay, DEFAULT_CREDIT_DAYS), amount: Math.round(debt) }];
      }
      // Qarz limiti: oshsa ogohlantirish (admin tasdiqlamasa saqlanmaydi)
      if (client.creditLimit != null && !data.confirmOverLimit) {
        const current = await clientDebt(tenantId, client.id, tx);
        if (current + debt > client.creditLimit + EPS) {
          throw new PipeError(`Qarz limiti oshadi: limit ${fmtMoney(client.creditLimit)}, hozirgi qarz ${fmtMoney(current)}, yangi qarz ${fmtMoney(debt)} so'm`,
            409, { code: 'CREDIT_LIMIT', limit: client.creditLimit, current, adding: debt });
        }
      }
    }

    const { pipelineId, stageId } = await stageFor(tx, tenantId, debt > EPS ? 'nasiya' : 'won');
    const deal = await tx.deal.create({
      data: {
        tenantId, clientId: client.id, productName: lines.map((l) => l.p.name).join(', ').slice(0, 250), title: `Savdo: ${client.name}`,
        amount: total, quantity: Math.max(1, Math.round(lines.reduce((s, l) => s + l.qty, 0))), paidAmount: 0, currency: 'UZS',
        status: 'won', stageId, pipelineId, managerId: actor && actor.id ? actor.id : null, closedAt: new Date(), stageUpdatedAt: new Date(),
        stockDecremented: true, source: 'oddiy', notes: str(data.note, 'Izoh', { required: false }),
      },
    });
    let cost = 0;
    for (const l of lines) {
      const before = await applyMove(tx, tenantId, l.p.id, -l.qty, 'SALE', { refType: 'Deal', refId: deal.id });
      const lineCost = round2(l.qty * before.avgCost);
      const lineTotal = round2(l.qty * l.price);
      cost += lineCost;
      await tx.pipeSaleLine.create({ data: { tenantId, dealId: deal.id, productId: l.p.id, qty: l.qty, price: l.price, unitCost: before.avgCost, total: lineTotal, cost: lineCost, profit: round2(lineTotal - lineCost) } });
    }
    cost = round2(cost);
    await tx.deal.update({ where: { id: deal.id }, data: { costPrice: cost } });

    for (const p of pays) {
      await tx.dealPayment.create({ data: { tenantId, dealId: deal.id, amount: p.amount, paidAt: asDate(saleDay), method: p.method, note: 'Savdo paytida', createdById: actor && actor.id ? actor.id : null } });
    }
    await dealPayments.syncPaid(tx, tenantId, deal.id);
    for (const s of schedule) {
      await tx.installment.create({ data: { tenantId, dealId: deal.id, dueDate: asDate(s.due), amount: s.amount, productName: deal.productName.slice(0, 120), month: sched.monthLabel(s.due) } });
    }
    if (schedule.length) await sched.rebalance(tx, tenantId, deal.id);
    return { dealId: deal.id, total, paid, debt, cost, profit: round2(total - cost), pays, touched: lines.map((l) => l.p.id), clientName: client.name };
  }, TX);

  await audit(actor, 'create', 'PipeSale', out.dealId, { total: out.total, paid: out.paid, debt: out.debt, clientId });
  for (const p of out.pays) await notifyPayment(tenantId, { clientName: out.clientName, amount: p.amount, method: p.method }).catch(() => {});
  await checkLowStock(tenantId, out.touched).catch(() => {});
  return out;
}

// Savdoni bekor qilish (soft delete): qoldiq qaytadi, to'lovlar teskari yoziladi, nasiya grafigi yopiladi, sdelka "Otkaz"ga o'tadi
async function cancelSale(actor, tenantId, dealId, reason) {
  const out = await prisma.$transaction(async (tx) => {
    const deal = await tx.deal.findFirst({ where: { id: dealId, tenantId, status: 'won', pipeLines: { some: {} } }, include: { pipeLines: true } });
    if (!deal) throw new PipeError('Savdo topilmadi yoki allaqachon bekor qilingan', 404);
    const touched = [];
    for (const l of deal.pipeLines) {
      await applyMove(tx, tenantId, l.productId, l.qty, 'SALE_REVERSE', { unitCost: l.unitCost, refType: 'Deal', refId: dealId, note: 'Savdo bekor qilindi' });
      touched.push(l.productId);
    }
    // To'langan pul qaytarilgan deb teskari yozuv bilan (daftar o'chirilmaydi)
    const paid = round2((await tx.dealPayment.aggregate({ where: { tenantId, dealId }, _sum: { amount: true } }))._sum.amount || 0);
    if (paid > 0) await tx.dealPayment.create({ data: { tenantId, dealId, amount: -paid, paidAt: new Date(), method: null, note: 'Savdo bekor qilindi (qaytarildi)', createdById: actor && actor.id ? actor.id : null } });
    await tx.installment.deleteMany({ where: { tenantId, dealId } });
    const lost = await stageFor(tx, tenantId, 'lost').catch(() => null);
    await tx.deal.update({ where: { id: dealId }, data: { status: 'lost', ...(lost ? { stageId: lost.stageId } : {}), notes: [deal.notes, `BEKOR QILINDI${reason ? ': ' + String(reason).slice(0, 200) : ''}`].filter(Boolean).join(' | '), stageUpdatedAt: new Date() } });
    await dealPayments.syncPaid(tx, tenantId, dealId);
    return touched;
  }, TX);
  await audit(actor, 'cancel', 'PipeSale', dealId, { reason: reason || null });
  await checkLowStock(tenantId, out).catch(() => {});
}

// ---- Klient to'lovi: eng eski qarzdan yopiladi ------------------------------------------
async function payClient(actor, tenantId, data) {
  const clientId = Number(data.clientId);
  const amount = Math.round(num(data.amount, "To'lov summasi", { min: 0, allowZero: false }));
  const method = METHODS.includes(data.method) ? data.method : 'cash';
  const when = day(data.date);
  const note = str(data.note, 'Izoh', { required: false });
  const out = await prisma.$transaction(async (tx) => {
    const client = await tx.client.findFirst({ where: { id: clientId, tenantId } });
    if (!client) throw new PipeError('Klient topilmadi', 404);
    const debt = await clientDebt(tenantId, clientId, tx);
    if (debt <= 0) throw new PipeError("Bu klientning qarzi yo'q");
    if (amount > debt + EPS) throw new PipeError(`To'lov qarzdan oshib ketdi (qarz: ${fmtMoney(debt)} so'm)`);
    // Eng eski to'lanmagan muddatdan boshlab sdelkalarga taqsimlash
    const deals = await tx.deal.findMany({
      where: { tenantId, clientId, status: 'won', pipeLines: { some: {} } },
      include: { installments: { orderBy: { dueDate: 'asc' } } }, orderBy: { createdAt: 'asc' },
    });
    const open = deals.filter((d) => d.amount - d.paidAmount > EPS).map((d) => {
      const firstUnpaid = d.installments.find((i) => !i.paid);
      return { d, key: firstUnpaid ? dateStr(firstUnpaid.dueDate) : dateStr(d.createdAt) };
    }).sort((a, b) => a.key.localeCompare(b.key));
    let left = amount;
    for (const { d } of open) {
      if (left <= 0) break;
      const take = Math.min(left, round2(d.amount - d.paidAmount));
      await tx.dealPayment.create({ data: { tenantId, dealId: d.id, amount: take, paidAt: asDate(when), method, note, createdById: actor && actor.id ? actor.id : null } });
      await dealPayments.syncPaid(tx, tenantId, d.id);
      await sched.rebalance(tx, tenantId, d.id);
      left = round2(left - take);
    }
    if (left > 0) { // qolgani — qo'lda kiritilgan (boshlang'ich) qarzdan
      await tx.client.update({ where: { id: clientId }, data: { debt: Math.max(0, round2((client.debt || 0) - left)) } });
    }
    return { clientName: client.name, debt: await clientDebt(tenantId, clientId, tx) };
  }, TX);
  await audit(actor, 'pay', 'PipeClient', clientId, { amount, method });
  await notifyPayment(tenantId, { clientName: out.clientName, amount, method }).catch(() => {});
  return { debt: out.debt };
}

// ---- Qarzdorlar: muddati o'tgan, bugun to'lashi kerak, umumiy qarz --------------------------
async function debtors(tenantId, today = ymd()) {
  const [deals, manual] = await Promise.all([
    prisma.deal.findMany({
      where: { tenantId, status: 'won', pipeLines: { some: {} }, clientId: { not: null } },
      select: { id: true, amount: true, paidAmount: true, clientId: true, client: { select: { id: true, name: true, phone: true } }, installments: { select: { dueDate: true, amount: true, paidAmount: true, paid: true } } },
    }),
    prisma.client.findMany({ where: { tenantId, debt: { gt: 0 } }, select: { id: true, name: true, phone: true, debt: true, debtDate: true } }),
  ]);
  const map = new Map();
  const get = (c) => map.get(c.id) || map.set(c.id, { clientId: c.id, name: c.name, phone: c.phone, debt: 0, overdue: 0, dueToday: 0, nextDue: null }).get(c.id);
  const addDue = (row, key, amt) => {
    if (key < today) row.overdue = round2(row.overdue + amt);
    else if (key === today) row.dueToday = round2(row.dueToday + amt);
    if (!row.nextDue || key < row.nextDue) row.nextDue = key;
  };
  for (const d of deals) {
    const remaining = round2(d.amount - d.paidAmount);
    if (remaining <= EPS) continue;
    const row = get(d.client);
    row.debt = round2(row.debt + remaining);
    for (const i of d.installments) {
      const left = sched.leftOf(i);
      if (left <= EPS) continue;
      addDue(row, dateStr(i.dueDate), left);
    }
  }
  for (const c of manual) {
    const row = get(c);
    row.debt = round2(row.debt + c.debt);
    addDue(row, c.debtDate ? dateStr(c.debtDate) : today, c.debt);
  }
  const list = [...map.values()].sort((a, b) => b.debt - a.debt);
  const sum = (k) => round2(list.reduce((s, x) => s + x[k], 0));
  return { total: sum('debt'), overdueTotal: sum('overdue'), todayTotal: sum('dueToday'), overdue: list.filter((x) => x.overdue > 0), dueToday: list.filter((x) => x.dueToday > 0), all: list };
}

module.exports = { METHODS, resolvePrice, clientDebt, createSale, cancelSale, payClient, debtors };
