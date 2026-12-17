/**
 * NASIYA (muddatli to'lov) va QARZDORLIK API
 * ═══════════════════════════════════════════════════════════════
 * Pul hisobi — BITTA yo'l:
 *   to'lov → DealPayment reestri (src/services/dealPayments.js) →
 *   deal.paidAmount = reestr yig'indisi → oylar qoplanishi qayta
 *   hisoblanadi (src/services/nasiyaSchedule.js rebalance).
 * Ilgari ikki tizim (bu fayl paidAmount'ni o'zi yozardi, sdelka oynasidagi
 * to'lovlar reestrdan) bir-birining summasini o'chirib yuborardi; qisman
 * to'lov ikki marta sanalardi.
 *
 * Shartnoma = nasiya turidagi bosqichdagi sdelka (stage.kind='nasiya')
 * yoki nasiya voronkasidagi (Pipeline.kind='nasiya') ochiq sdelka.
 * Qarzdorlar = nasiya + qarzdor turidagi sdelkalar qoldig'i + sdelkasiz
 * qo'lda yozilgan mijoz qarzi (Client.debt, faqat clients.debt ruxsati bilan).
 * Bosqich nomi hech qayerda ishlatilmaydi.
 *
 * Olib tashlangan (UI'da chaqiruvchisi yo'q, buzuq edi): /stats, /excel-data,
 * /update-cell, /excel-add, /toggle-installment, /import-excel,
 * /import-template, /auto-generate-tasks, /quick-add (→ POST /contracts).
 */
const express = require('express');
const prisma = require('../config/database');
const stageKinds = require('../config/stageKinds');
const { protect, requirePermission, requireSection, hasPermission } = require('../middleware/auth');
const { canAccessDeal, dealOwnershipWhere } = require('../utils/dealAccess');
const { normalizePhone } = require('../utils/phone');
const { sendServerError } = require('../utils/response');
const { notifyDashboard } = require('../utils/liveUpdate');
const dealPayments = require('../services/dealPayments');
const sched = require('../services/nasiyaSchedule');
const dealStage = require('../services/dealStage');
const currency = require('../services/currency');
const { resolveNasiyaPipeline } = require('../utils/deliveryPipelines');

const router = express.Router();
router.use(protect);
router.use(requireSection('nasiya'));

const REMINDER = 'Nasiya eslatma';          // deals.js NASIYA_REMINDER_ACTION bilan bir xil
const REMIND_DAYS_BEFORE = 3;
const EPS = 0.5;
const SYM = { UZS: "so'm", USD: '$', EUR: '€' };
const fmt = (v, cur) => Math.round(Number(v) || 0).toLocaleString('ru-RU') + ' ' + (SYM[cur] || cur || "so'm");

function fail(res, e, fallback) {
  if (e && (e instanceof dealPayments.PaymentError || e instanceof sched.ScheduleError)) return res.status(e.status || 400).json({ message: e.message, error: e.message });
  return sendServerError(res, e, fallback);
}

/** Tenantdagi nasiya / qarzdor bosqichlari (tur bo'yicha) va nasiya voronkasidagi ochiq bosqichlar. */
async function kinds(tenantId) {
  const [stages, pipes] = await Promise.all([
    prisma.pipelineStage.findMany({ where: { tenantId }, select: { id: true, name: true, kind: true, isLost: true, statusType: true, pipelineId: true } }),
    prisma.pipeline.findMany({ where: { tenantId, kind: 'nasiya' }, select: { id: true } })
  ]);
  const nasiyaPipeIds = pipes.map(p => p.id);
  const lost = (s) => s.isLost === true || s.statusType === 'lost';
  return {
    nasiyaStageIds: stages.filter(s => stageKinds.isNasiya(s) || (nasiyaPipeIds.includes(s.pipelineId) && !lost(s) && !stageKinds.isDebtor(s))).map(s => s.id),
    debtorStageIds: stages.filter(s => stageKinds.isDebtor(s)).map(s => s.id)
  };
}

const dealInclude = {
  client: { select: { id: true, name: true, phone: true, phone2: true, city: true } },
  manager: { select: { id: true, fullName: true, email: true } },
  stage: { select: { id: true, name: true, color: true, kind: true } },
  installments: { orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], select: { id: true, dueDate: true, amount: true, paidAmount: true, paid: true, paidAt: true, month: true } }
};

function shapeContract(d, today, fx) {
  const st = sched.status(d, d.installments, today);
  const cur = d.currency || 'UZS';
  const toBase = (v) => (fx && fx.enabled && cur !== fx.currency) ? fx.convert(v, cur, new Date()) : v;
  return {
    id: d.id, productName: d.productName, currency: cur, createdAt: d.createdAt, notes: d.notes,
    client: d.client, manager: d.manager ? { id: d.manager.id, name: d.manager.fullName || d.manager.email } : null,
    stage: d.stage,
    installments: d.installments.map(i => ({ id: i.id, dueDate: sched.dayKey(i.dueDate), amount: i.amount, paidAmount: i.paidAmount, paid: i.paid, paidAt: i.paidAt, month: i.month })),
    ...st,
    remainingBase: toBase(st.remaining), overdueBase: toBase(st.overdueAmount)
  };
}

/** To'liq to'langan oylarning (yoki yopilgan shartnomaning) eslatma vazifalarini yopish. */
async function closeReminders(tx, tenantId, dealId, installments, closed) {
  const where = { tenantId, dealId, actionType: REMINDER, completed: false };
  if (!closed) {
    const paid = installments.filter(i => i.paid).map(i => new Date(i.dueDate).getTime());
    if (!paid.length) return;
    where.dueDate = { lte: new Date(Math.max(...paid)) };
  }
  await tx.task.updateMany({ where, data: { completed: true, status: 'completed', completedAt: new Date(), result: "To'lov qabul qilindi" } });
}

/** Har to'lanmagan oy uchun muddatidan 3 kun oldin eslatma vazifasi. */
async function createReminders(tx, { tenantId, deal, installments, userId }) {
  await tx.task.deleteMany({ where: { tenantId, dealId: deal.id, actionType: REMINDER, completed: false } });
  const cur = deal.currency || 'UZS';
  for (const it of installments) {
    if (it.paid) continue;
    const due = new Date(it.dueDate);
    await tx.task.create({ data: {
      tenantId, dealId: deal.id, clientId: deal.clientId || null, assignedToId: deal.managerId || userId || null,
      title: `Nasiya to'lovi: ${sched.dayKey(due)} — ${fmt(sched.leftOf(it), cur)}`,
      description: `${deal.productName || 'Shartnoma'} · ${it.month || ''}. Mijozga to'lov kunini eslating.`,
      dueDate: new Date(due.getTime() - REMIND_DAYS_BEFORE * 86400000), dueTime: '10:00', actionType: REMINDER, priority: 'high'
    } });
  }
}

/** Sdelkani tekshirib oladi (tenant + egalik). Topilmasa yoki ruxsat yo'q — null. */
async function accessibleDeal(req, id) {
  if (!Number.isInteger(Number(id))) return null;
  const deal = await prisma.deal.findFirst({ where: { id: Number(id), tenantId: req.user.tenantId }, include: { tasks: { select: { assignedToId: true } } } });
  if (!deal || !canAccessDeal(deal, req.user.id, req.user.role, req.user)) return null;
  return deal;
}

// ── GET /api/nasiya/list-deals — shartnomalar (holati serverda hisoblanadi) ──
router.get('/list-deals', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { nasiyaStageIds } = await kinds(tenantId);
    const ownership = dealOwnershipWhere(req.user);
    const deals = await prisma.deal.findMany({
      where: { tenantId, stageId: { in: nasiyaStageIds }, ...(ownership ? { AND: [ownership] } : {}) },
      include: dealInclude, orderBy: { createdAt: 'desc' }, take: 3000
    });
    const fx = await currency.context(tenantId).catch(() => null);
    const today = sched.dayKey(new Date());
    res.json({ contracts: deals.map(d => shapeContract(d, today, fx)), today, baseCurrency: fx ? fx.currency : 'UZS', truncated: deals.length === 3000 });
  } catch (e) { fail(res, e, "Nasiya ro'yxatini yuklab bo'lmadi"); }
});

// ── GET /api/nasiya/contracts/:id — shartnoma + to'lovlar tarixi ──
router.get('/contracts/:id', async (req, res) => {
  try {
    const deal = await accessibleDeal(req, req.params.id);
    if (!deal) return res.status(404).json({ message: 'Shartnoma topilmadi' });
    const full = await prisma.deal.findFirst({ where: { id: deal.id, tenantId: req.user.tenantId }, include: dealInclude });
    const fx = await currency.context(req.user.tenantId).catch(() => null);
    const ledger = await dealPayments.list(req.user.tenantId, full);
    res.json({ contract: shapeContract(full, sched.dayKey(new Date()), fx), payments: ledger.payments || [] });
  } catch (e) { fail(res, e, "Shartnomani yuklab bo'lmadi"); }
});

// ── POST /api/nasiya/record-payment — to'lov qabul qilish ──
// { dealId | installmentId, amount?, paidAt?(YYYY-MM-DD), method?, note|notes }
// installmentId berilib summa berilmasa — shu oyning qolgan qismi.
router.post('/record-payment', requirePermission('nasiya.payment'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const body = req.body || {};
    let dealId = Number(body.dealId);
    let inst = null;
    if (body.installmentId) {
      inst = await prisma.installment.findFirst({ where: { id: Number(body.installmentId), tenantId } });
      if (!inst) return res.status(404).json({ message: 'Nasiya oyi topilmadi', error: 'Nasiya oyi topilmadi' });
      dealId = inst.dealId;
    }
    const deal = await accessibleDeal(req, dealId);
    if (!deal) return res.status(404).json({ message: 'Sdelka topilmadi', error: 'Sdelka topilmadi' });

    let amount = body.amount;
    if ((amount === undefined || amount === null || amount === '' || Number(amount) === 0) && inst) {
      amount = Math.min(sched.leftOf(inst), Math.max(0, (Number(deal.amount) || 0) - (Number(deal.paidAmount) || 0)));
      if (!(amount > EPS)) return res.status(400).json({ message: "Bu oy allaqachon to'langan", error: "Bu oy allaqachon to'langan" });
    }
    const note = String(body.note || body.notes || '').trim() || (inst ? `${inst.month || sched.dayKey(inst.dueDate)} uchun` : null);
    const r = await dealPayments.add({ tenantId, deal, userId: req.userId, amount, paidAt: body.paidAt, method: body.method, note });

    const rb = await prisma.$transaction(async (tx) => {
      const out = r.schedule || await sched.rebalance(tx, tenantId, deal.id);
      await closeReminders(tx, tenantId, deal.id, out.installments, r.fullyPaid);
      await tx.activityLog.create({ data: {
        tenantId, dealId: deal.id, userId: req.userId || null, action: "Nasiya to'lovi",
        details: `${fmt(r.payment.amount, deal.currency)} qabul qilindi${note ? ' — ' + note : ''}. Qoldiq: ${fmt(Math.max(0, r.total - r.paid), deal.currency)}`
      } });
      return out;
    });
    notifyDashboard(req);
    const fresh = await prisma.deal.findFirst({ where: { id: deal.id, tenantId }, include: dealInclude });
    res.json({ success: true, payment: r.payment, closedMonths: rb.paidIds.length, contract: shapeContract(fresh, sched.dayKey(new Date()), null) });
  } catch (e) { fail(res, e, "To'lovni saqlab bo'lmadi"); }
});

// ── DELETE /api/nasiya/payments/:id — xato kiritilgan to'lovni bekor qilish ──
router.delete('/payments/:id', requirePermission('nasiya.payment'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const p = await prisma.dealPayment.findFirst({ where: { id: Number(req.params.id) || 0, tenantId } });
    if (!p) return res.status(404).json({ message: "To'lov topilmadi" });
    const deal = await accessibleDeal(req, p.dealId);
    if (!deal) return res.status(404).json({ message: "To'lov topilmadi" });
    await dealPayments.remove({ tenantId, dealId: deal.id, paymentId: p.id });
    await prisma.$transaction(async (tx) => {
      await tx.activityLog.create({ data: { tenantId, dealId: deal.id, userId: req.userId || null, action: "Nasiya to'lovi bekor qilindi", details: `${fmt(p.amount, deal.currency)} (${sched.dayKey(p.paidAt)})` } });
    });
    notifyDashboard(req);
    res.json({ success: true });
  } catch (e) { fail(res, e, "To'lovni bekor qilib bo'lmadi"); }
});

// ── POST /api/nasiya/contracts — yangi shartnoma (mijoz + sdelka + jadval + eslatmalar) ──
router.post('/contracts', requirePermission('nasiya.create'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const b = req.body || {};
    const clientName = String(b.clientName || '').trim().slice(0, 120);
    const phone = normalizePhone(b.phone || '') || String(b.phone || '').trim().slice(0, 30);
    const productName = String(b.productName || '').trim().slice(0, 200);
    if (!clientName || !productName) return res.status(400).json({ message: 'Mijoz ismi va mahsulot majburiy' });
    const cur = currency.isSupported(b.currency) ? b.currency : 'UZS';
    const plan = sched.buildSchedule({ total: b.amount, downPayment: Number(b.downPayment) || 0, months: b.months, firstDue: b.firstDue });

    // Bosqich: nasiya voronkasidagi nasiya turidagi bosqich → istalgan nasiya turidagi bosqich
    const pipe = await resolveNasiyaPipeline(prisma, tenantId);
    const stages = await prisma.pipelineStage.findMany({ where: { tenantId }, orderBy: [{ order: 'asc' }, { id: 'asc' }] });
    const stage = (pipe && stages.find(s => s.pipelineId === pipe.id && stageKinds.isNasiya(s))) || stages.find(s => stageKinds.isNasiya(s));
    if (!stage) return res.status(400).json({ message: "Voronkada nasiya turidagi bosqich yo'q — Sozlamalar → Voronkalar'da bosqich turini \"Nasiya\" qiling" });

    let managerId = req.userId;
    if (b.managerId && req.user.role === 'admin') {
      const m = await prisma.user.findFirst({ where: { id: Number(b.managerId), tenantId, isActive: true }, select: { id: true } });
      if (m) managerId = m.id;
    }

    const deal = await prisma.$transaction(async (tx) => {
      let client = phone ? await tx.client.findFirst({ where: { tenantId, OR: [{ phone }, { phone2: phone }] } }) : null;
      if (!client) client = await tx.client.create({ data: { tenantId, name: clientName, phone: phone || null, city: String(b.city || '').trim().slice(0, 80) || null, ownerId: managerId } });
      const d = await tx.deal.create({ data: {
        tenantId, productName, title: productName, amount: Number(b.amount), currency: cur, clientId: client.id,
        managerId, ownerId: managerId, stageId: stage.id, pipelineId: stage.pipelineId, status: dealStage.statusForStage(stage),
        closedAt: new Date(), stageUpdatedAt: new Date(), notes: String(b.notes || '').trim().slice(0, 2000) || null, source: 'nasiya'
      } });
      await tx.dealStageHistory.create({ data: { tenantId, dealId: d.id, fromStageId: null, toStageId: stage.id, changedById: req.userId || null } });
      for (const it of plan) await tx.installment.create({ data: { tenantId, dealId: d.id, dueDate: it.dueDate, amount: it.amount, month: it.month, productName } });
      await tx.activityLog.create({ data: { tenantId, dealId: d.id, userId: req.userId || null, action: 'Nasiya shartnomasi tuzildi', details: `${fmt(b.amount, cur)}, ${plan.length} oy, birinchi to'lov ${plan[0].dueKey}` } });
      return d;
    });
    if (Number(b.downPayment) > 0) {
      await dealPayments.add({ tenantId, deal, userId: req.userId, amount: Number(b.downPayment), method: b.method, note: "Boshlang'ich to'lov" });
    }
    await prisma.$transaction(async (tx) => {
      const rb = await sched.rebalance(tx, tenantId, deal.id);
      const fresh = await tx.deal.findFirst({ where: { id: deal.id, tenantId } });
      await createReminders(tx, { tenantId, deal: fresh, installments: rb.installments, userId: req.userId });
    });
    notifyDashboard(req);
    res.status(201).json({ success: true, dealId: deal.id });
  } catch (e) { fail(res, e, "Shartnomani saqlab bo'lmadi"); }
});

// ── POST /api/nasiya/contracts/:id/schedule — jadvalni (qayta) tuzish ──
// To'lovlar tarixi o'zgarmaydi: yangi oylar reestrdan qayta qoplanadi.
router.post('/contracts/:id/schedule', requirePermission('nasiya.edit'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const deal = await accessibleDeal(req, req.params.id);
    if (!deal) return res.status(404).json({ message: 'Shartnoma topilmadi' });
    const b = req.body || {};
    const plan = sched.buildSchedule({ total: deal.amount, downPayment: Number(b.downPayment) || 0, months: b.months, firstDue: b.firstDue });
    await prisma.$transaction(async (tx) => {
      await tx.installment.deleteMany({ where: { tenantId, dealId: deal.id } });
      for (const it of plan) await tx.installment.create({ data: { tenantId, dealId: deal.id, dueDate: it.dueDate, amount: it.amount, month: it.month, productName: deal.productName } });
      const rb = await sched.rebalance(tx, tenantId, deal.id);
      await createReminders(tx, { tenantId, deal, installments: rb.installments, userId: req.userId });
      await tx.activityLog.create({ data: { tenantId, dealId: deal.id, userId: req.userId || null, action: 'Nasiya jadvali tuzildi', details: `${plan.length} oy, birinchi to'lov ${plan[0].dueKey}` } });
    });
    res.json({ success: true });
  } catch (e) { fail(res, e, "Jadvalni saqlab bo'lmadi"); }
});

// ── GET /api/nasiya/debtors — qarzdorlar (server hisoblaydi, sahifa faqat ko'rsatadi) ──
router.get('/debtors', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const { nasiyaStageIds, debtorStageIds } = await kinds(tenantId);
    const ownership = dealOwnershipWhere(req.user);
    const deals = await prisma.deal.findMany({
      where: { tenantId, stageId: { in: [...nasiyaStageIds, ...debtorStageIds] }, ...(ownership ? { AND: [ownership] } : {}) },
      include: { ...dealInclude, tasks: { where: { completed: false }, orderBy: { dueDate: 'asc' }, take: 1, select: { id: true, dueDate: true, dueTime: true, title: true } } },
      take: 5000
    });
    const fx = await currency.context(tenantId).catch(() => null);
    const today = sched.dayKey(new Date());
    const bucketOf = (n) => !n ? 'none' : n <= 30 ? '1-30' : n <= 60 ? '31-60' : '60+';
    const rows = [];
    for (const d of deals) {
      const c = shapeContract(d, today, fx);
      if (c.remaining <= EPS) continue;
      // Jadvalsiz qarz: muddati — qarzdor/nasiya bosqichiga o'tgan kun
      if (!c.months) {
        const since = sched.dayKey(d.stageUpdatedAt || d.updatedAt || d.createdAt);
        c.overdueDays = Math.max(0, sched.daysBetween(since, today));
        c.overdueSince = since; c.overdueAmount = c.remaining; c.overdueBase = c.remainingBase; c.bucket = bucketOf(c.overdueDays);
      }
      rows.push({ type: 'deal', key: 'd' + d.id, ...c, nextTask: d.tasks[0] || null, kind: stageKinds.kindOf(d.stage) });
    }
    // Sdelkasiz (qo'lda) qarz — Client.debt; debtDate = to'lash muddati
    const canManual = hasPermission(req.user, 'clients.debt');
    if (canManual) {
      const clients = await prisma.client.findMany({ where: { tenantId, debt: { gt: 0 } }, select: { id: true, name: true, phone: true, phone2: true, city: true, debt: true, debtDate: true, debtNotes: true }, take: 5000 });
      for (const c of clients) {
        const due = c.debtDate ? sched.dayKey(c.debtDate) : null;
        const od = due && due < today ? sched.daysBetween(due, today) : 0;
        const base = fx && fx.enabled ? fx.convert(c.debt, 'UZS', new Date()) : c.debt;
        rows.push({ type: 'manual', key: 'c' + c.id, id: c.id, client: { id: c.id, name: c.name, phone: c.phone, phone2: c.phone2, city: c.city },
          productName: c.debtNotes || 'Sdelkasiz qarz', currency: 'UZS', remaining: c.debt, remainingBase: base, months: 0, installments: [],
          overdueAmount: od ? c.debt : 0, overdueBase: od ? base : 0, overdueDays: od, overdueSince: od ? due : null, bucket: bucketOf(od),
          next: due && due >= today ? { date: due, amount: c.debt } : null, dueDate: due, notes: c.debtNotes });
      }
    }
    rows.sort((a, b) => (b.overdueDays - a.overdueDays) || (b.remainingBase - a.remainingBase));
    res.json({ rows, today, baseCurrency: fx ? fx.currency : 'UZS', canManual });
  } catch (e) { fail(res, e, "Qarzdorlarni yuklab bo'lmadi"); }
});

module.exports = router;
