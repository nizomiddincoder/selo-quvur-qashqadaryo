/**
 * TARIX — yopilgan oylar (qarang: src/services/periodClose.js).
 *
 * Hamma marshrut faqat ADMIN uchun: bu yerda kompaniyaning moliyaviy
 * yakuni (tushum, foyda, xodimlar oyligi) turadi va oyni yopish/qayta
 * ochish butun jamoaning ish stoliga ta'sir qiladi.
 *
 * Yopilgan oy yozuvlari FAQAT O'QILADI: tahrirlash/o'chirish marshrutlari
 * ularni "topmaydi" (ochiq davr filtri). Yagona yozish amallari — sdelkani
 * voronkaga qaytarish va oxirgi oyni qayta ochish.
 */
const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole } = require('../middleware/auth');
const { logAudit } = require('../middleware/auditLog');
const periods = require('../services/periodClose');

const router = express.Router();
router.use(protect, requireRole('admin'));

const isPostgres = /^postgres(ql)?:\/\//.test(process.env.DATABASE_URL || '');
const ci = isPostgres ? { mode: 'insensitive' } : {};
const PAGE_SIZE = 50;
const OUTCOMES = ['won', 'lost', 'open'];

const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

async function loadPeriod(req, res) {
  const id = idOf(req.params.id);
  const period = id && await prisma.closedPeriod.findFirst({ where: { id, tenantId: req.user.tenantId } });
  if (!period) { res.status(404).json({ message: 'Yopilgan oy topilmadi' }); return null; }
  return period;
}

function periodRow(p, closedByName) {
  const s = periods.parseSummary(p.summary);
  return {
    id: p.id, title: p.title, month: p.month, note: p.note,
    startDate: p.startDate, endDate: p.endDate, closedAt: p.closedAt, closedBy: closedByName || null,
    dealsCount: p.dealsCount, tasksCount: p.tasksCount, expensesCount: p.expensesCount,
    currency: s.currency || 'UZS',   // eski (valyutasiz) hisobotlar — so'mda
    leads: s.sales?.leads || 0,
    // Eski hisobotlarda bu maydonlar yo'q: u paytda hamma sdelka tarixga o'tgan
    handled: s.sales?.handled ?? ((s.sales?.wonCount || 0) + (s.sales?.lostCount || 0)),
    carried: s.sales?.carried || 0,
    wonCount: s.sales?.wonCount || 0,
    wonAmount: s.sales?.wonAmount || 0,
    paid: s.sales?.paid || 0,
    debt: s.sales?.debt || 0,
    auto: !!s.auto,
    conversion: s.sales?.conversion || 0,
    expenses: s.expenses?.total || 0,
    netProfit: s.netProfit || 0
  };
}

/** Barcha yopilgan oylar yig'indisi. Pul turli valyutada bo'lsa qo'shilmaydi — har biri alohida. */
function periodTotals(rows) {
  const byCurrency = new Map();
  for (const p of rows) {
    const t = byCurrency.get(p.currency) || { currency: p.currency, months: 0, leads: 0, handled: 0, wonCount: 0, wonAmount: 0, paid: 0, debt: 0, expenses: 0, netProfit: 0 };
    t.months += 1;
    for (const k of ['leads', 'handled', 'wonCount', 'wonAmount', 'paid', 'debt', 'expenses', 'netProfit']) t[k] += Number(p[k]) || 0;
    byCurrency.set(p.currency, t);
  }
  return [...byCurrency.values()];
}

/** GET /api/history/periods — yopilgan oylar (yangisi tepada) */
router.get('/periods', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const [rows, openDeals, openExpenses] = await Promise.all([
      prisma.closedPeriod.findMany({ where: { tenantId }, orderBy: [{ closedAt: 'desc' }, { id: 'desc' }] }),
      // Faqat hali yopilmagan (ochiq davr) yozuvlar — yopilganlar jadvalda qoladi
      prisma.deal.count({ where: { tenantId, closedPeriodId: null } }),
      prisma.expense.count({ where: { tenantId, closedPeriodId: null } })
    ]);
    const userIds = [...new Set(rows.map(r => r.closedById).filter(Boolean))];
    const users = userIds.length
      ? await prisma.user.findMany({ where: { id: { in: userIds }, tenantId }, select: { id: true, fullName: true, email: true } })
      : [];
    const nameOf = (id) => { const u = users.find(x => x.id === id); return u ? (u.fullName || u.email) : null; };
    const list = rows.map(p => periodRow(p, nameOf(p.closedById)));
    res.json({
      periods: list,
      totals: periodTotals(list),
      // Faqat eng oxirgi yopilgan oyni qayta ochish mumkin
      reopenableId: rows.length ? rows[0].id : null,
      current: { deals: openDeals, expenses: openExpenses }
    });
  } catch (e) { next(e); }
});

/** GET /api/history/preview?endDate=YYYY-MM-DD — hozir yopilsa nima bo'ladi (bazaga yozmaydi) */
router.get('/preview', async (req, res, next) => {
  try {
    res.json(await periods.preview(req.user.tenantId, req.query.endDate));
  } catch (e) { next(e); }
});

/** POST /api/history/close — oyni yopish */
router.post('/close', async (req, res, next) => {
  try {
    const b = req.body || {};
    // Tasodifiy/takroriy so'rovdan himoya: brauzer aniq tasdiq yuboradi
    if (b.confirm !== true) return res.status(400).json({ message: 'Oyni yopishni tasdiqlang' });
    const period = await periods.closePeriod({
      tenantId: req.user.tenantId,
      userId: req.user.id,
      endDate: b.endDate,
      title: b.title,
      note: b.note,
      resetSalaries: b.resetSalaries !== false
    });
    logAudit('PERIOD_CLOSED', `Oy yopildi: ${period.title} — ${period.dealsCount} sdelka, ${period.expensesCount} xarajat, ${period.tasksCount} vazifa`, req.user.id, req.user.email, req.ip);
    // Ochiq turgan sahifalar (voronka, vazifalar) yangilansin
    const broadcast = req.app.get('broadcast');
    if (typeof broadcast === 'function') {
      try { broadcast({ type: 'period_closed', tenantId: req.user.tenantId, periodId: period.id, title: period.title }); } catch (_) {}
    }
    res.status(201).json({ message: `${period.title} yopildi va tarixga o'tkazildi`, period: periodRow(period, req.user.fullName || req.user.email) });
  } catch (e) { next(e); }
});

/** GET /api/history/periods/:id — yakuniy hisobot */
router.get('/periods/:id', async (req, res, next) => {
  try {
    const period = await loadPeriod(req, res);
    if (!period) return;
    const latest = await prisma.closedPeriod.findFirst({ where: { tenantId: req.user.tenantId }, orderBy: [{ closedAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    const by = period.closedById
      ? await prisma.user.findFirst({ where: { id: period.closedById, tenantId: req.user.tenantId }, select: { fullName: true, email: true } })
      : null;
    res.json({
      ...periodRow(period, by ? (by.fullName || by.email) : null),
      canReopen: !!latest && latest.id === period.id,
      summary: periods.publicSummary(periods.parseSummary(period.summary))
    });
  } catch (e) { next(e); }
});

function dealsWhere(req, period) {
  const where = { tenantId: req.user.tenantId, closedPeriodId: period.id };
  const { outcome, managerId, search } = req.query;
  if (OUTCOMES.includes(outcome)) where.archivedOutcome = outcome;
  const mid = idOf(managerId);
  if (mid) where.managerId = mid;
  const q = typeof search === 'string' ? search.trim().slice(0, 100) : '';
  if (q) {
    where.OR = [
      { title: { contains: q, ...ci } },
      { productName: { contains: q, ...ci } },
      { client: { name: { contains: q, ...ci } } },
      { client: { phone: { contains: q } } }
    ];
  }
  return where;
}

const DEAL_SELECT = {
  id: true, title: true, productName: true, amount: true, paidAmount: true, currency: true, source: true,
  archivedStageName: true, archivedOutcome: true, createdAt: true, closedAt: true, notes: true,
  client: { select: { id: true, name: true, phone: true } },
  manager: { select: { id: true, fullName: true, email: true } }
};

/** GET /api/history/periods/:id/deals — shu oyning sdelkalari (qidiruv, filtr, sahifalash) */
router.get('/periods/:id/deals', async (req, res, next) => {
  try {
    const period = await loadPeriod(req, res);
    if (!period) return;
    const where = dealsWhere(req, period);
    const page = Math.max(1, idOf(req.query.page) || 1);
    const [total, rows] = await Promise.all([
      prisma.deal.count({ where }),
      prisma.deal.findMany({ where, select: DEAL_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE })
    ]);
    res.json({ total, page, pageSize: PAGE_SIZE, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), deals: rows });
  } catch (e) { next(e); }
});

/** GET /api/history/periods/:id/expenses */
router.get('/periods/:id/expenses', async (req, res, next) => {
  try {
    const period = await loadPeriod(req, res);
    if (!period) return;
    const rows = await prisma.expense.findMany({
      where: { tenantId: req.user.tenantId, closedPeriodId: period.id },
      select: { id: true, description: true, amount: true, category: true, date: true, createdBy: { select: { fullName: true, email: true } } },
      orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1000
    });
    res.json({ expenses: rows });
  } catch (e) { next(e); }
});

/** GET /api/history/periods/:id/tasks — shu oyda bajarilgan vazifalar */
router.get('/periods/:id/tasks', async (req, res, next) => {
  try {
    const period = await loadPeriod(req, res);
    if (!period) return;
    const rows = await prisma.task.findMany({
      where: { tenantId: req.user.tenantId, closedPeriodId: period.id },
      select: {
        id: true, title: true, actionType: true, result: true, dueDate: true, completedAt: true, updatedAt: true,
        assignedTo: { select: { fullName: true, email: true } }, client: { select: { name: true } }
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 1000
    });
    res.json({ tasks: rows });
  } catch (e) { next(e); }
});

// CSV: Excel formulasi sifatida bajarilmasin (=, +, -, @ bilan boshlangan katak)
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const OUTCOME_LABEL = { won: 'Yutilgan', lost: "Yo'qotilgan", open: 'Jarayonda' };

/** GET /api/history/periods/:id/export.csv — shu oy sdelkalari Excel uchun */
router.get('/periods/:id/export.csv', async (req, res, next) => {
  try {
    const period = await loadPeriod(req, res);
    if (!period) return;
    const rows = await prisma.deal.findMany({
      where: dealsWhere(req, period), select: DEAL_SELECT, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 50000
    });
    const head = ['ID', 'Sana', 'Mijoz', 'Telefon', 'Sdelka', 'Summa', "To'langan", 'Valyuta', 'Natija', 'Bosqich', 'Menejer', 'Manba'];
    const lines = [head.join(';')];
    for (const d of rows) {
      lines.push([
        d.id, new Date(d.createdAt).toISOString().slice(0, 10), d.client?.name, d.client?.phone,
        d.title || d.productName, d.amount, d.paidAmount, d.currency || 'UZS', OUTCOME_LABEL[d.archivedOutcome] || '',
        d.archivedStageName, d.manager ? (d.manager.fullName || d.manager.email) : '', d.source
      ].map(csvCell).join(';'));
    }
    logAudit('PERIOD_EXPORTED', `Tarix eksport: ${period.title} (${rows.length} sdelka)`, req.user.id, req.user.email, req.ip);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tarix-${period.month}.csv"`);
    res.send('﻿' + lines.join('\r\n'));
  } catch (e) { next(e); }
});

/** POST /api/history/deals/:id/restore — sdelkani joriy voronkaga qaytarish */
router.post('/deals/:id/restore', async (req, res, next) => {
  try {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ message: "Noto'g'ri sdelka" });
    const deal = await periods.restoreDeal(req.user.tenantId, id);
    logAudit('PERIOD_DEAL_RESTORED', `Sdelka tarixdan qaytarildi: #${deal.id} ${deal.title || deal.productName || ''}`, req.user.id, req.user.email, req.ip);
    res.json({ message: 'Sdelka joriy voronkaga qaytarildi', deal });
  } catch (e) { next(e); }
});

/** POST /api/history/periods/:id/reopen — eng oxirgi yopilgan oyni qayta ochish */
router.post('/periods/:id/reopen', async (req, res, next) => {
  try {
    const id = idOf(req.params.id);
    if (!id) return res.status(400).json({ message: "Noto'g'ri davr" });
    if (!req.body || req.body.confirm !== true) return res.status(400).json({ message: 'Qayta ochishni tasdiqlang' });
    const r = await periods.reopenPeriod(req.user.tenantId, id);
    logAudit('PERIOD_REOPENED', `Oy qayta ochildi: ${r.title} — ${r.deals} sdelka, ${r.expenses} xarajat, ${r.tasks} vazifa qaytdi`, req.user.id, req.user.email, req.ip);
    res.json({ message: `${r.title} qayta ochildi — yozuvlar joriy davrga qaytdi`, ...r });
  } catch (e) { next(e); }
});

module.exports = router;
