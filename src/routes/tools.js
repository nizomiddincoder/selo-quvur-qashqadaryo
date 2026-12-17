const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { protect, requireRole } = require('../middleware/auth');
const { logAudit } = require('../middleware/auditLog');
const cacheService = require('../services/cacheService');
const { sendServerError } = require('../utils/response');

router.use(protect);
router.use(requireRole('admin'));

// ── SOZLAMALARNI SAQLASH ──
// MUHIM: bu uchta sozlama (lead avto-bo'lish, avto-xabarlar, rollar
// ruxsati) ilgari oddiy modul o'zgaruvchisida — server xotirasida —
// saqlanardi. Ikkita jiddiy oqibati bor edi:
//   1. Har safar server qayta ishga tushganda (har bir deploy'da)
//      admin kiritgan sozlama izsiz yo'qolardi — "Saqlandi" yozuvi
//      chiqsa ham.
//   2. O'zgaruvchi global bo'lgani uchun BARCHA kompaniyalar uchun bitta
//      edi: bir kompaniya rollar ruxsatini o'zgartirsa, u boshqa barcha
//      kompaniyalarga ham tarqalardi.
// Endi har bir sozlama tenant'ning o'z `settings` (JSON) ustunida
// saqlanadi — schema'da aynan shu maqsad uchun mavjud maydon.

// (Eski tenant.settings JSON yordamchilari olib tashlandi — ularni o'qiydigan kod qolmagan.)

// 1. AUDIT LOGS
router.get('/audit-logs', async (req, res) => {
  try {
    const { action, userId, q, page = 1, limit = 50 } = req.query;
    const pageNum = Number(page);
    const limitNum = Number(limit);
    const skip = (pageNum - 1) * limitNum;

    const where = { tenantId: req.user.tenantId };
    if (action) where.action = action;
    if (userId) where.userId = Number(userId);
    if (q) {
      where.OR = [
        { details: { contains: String(q), mode: 'insensitive' } },
        { action: { contains: String(q), mode: 'insensitive' } }
      ];
    }

    const [logs, total] = await Promise.all([
      prisma.activityLog.findMany({
        where,
        include: {
          user: { select: { id: true, fullName: true, email: true, role: true, avatar: true } },
          deal: { select: { id: true, productName: true, amount: true } }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum
      }),
      prisma.activityLog.count({ where })
    ]);

    const users = await prisma.user.findMany({
      where: { isActive: true, tenantId: req.user.tenantId },
      select: { id: true, fullName: true, email: true }
    });

    res.json({
      logs,
      users,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum)
      }
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

// 2. ROUND ROBIN LEAD DISTRIBUTION — haqiqiy sozlama CompanySettings.leadAssignMode
// (src/services/leadAssign.js shu ustunni o'qiydi). Ilgari bu tab tenant.settings
// ichidagi `roundRobin` JSON'iga yozardi, uni hech bir kod o'qimasdi — "FAOL"
// ko'rsatilib, amalda hech narsa ishlamasdi.
router.get('/round-robin', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const [managers, cs] = await Promise.all([
      prisma.user.findMany({
        where: { isActive: true, role: { in: ['manager', 'operator'] }, tenantId },
        select: { id: true, fullName: true, email: true, role: true },
        orderBy: { id: 'asc' }
      }),
      prisma.companySettings.findFirst({ where: { tenantId }, select: { leadAssignMode: true } })
    ]);
    const mode = cs ? cs.leadAssignMode : 'none';
    res.json({ config: { enabled: mode === 'round_robin', mode }, managers });
  } catch (err) {
    sendServerError(res, err);
  }
});

router.post('/round-robin', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const enabled = Boolean(req.body.enabled);
    const cur = await prisma.companySettings.findFirst({ where: { tenantId }, select: { leadAssignMode: true } });
    // O'chirilganda "least_open" rejimi ham bo'lsa — tegilmaydi, faqat round_robin ↔ none
    const next = enabled ? 'round_robin' : ((cur && cur.leadAssignMode === 'least_open') ? 'least_open' : 'none');
    await prisma.companySettings.upsert({ where: { tenantId }, update: { leadAssignMode: next }, create: { tenantId, leadAssignMode: next } });
    logAudit('ROUND_ROBIN_UPDATE', `Lead avto-bo'lish: ${next}`, req.userId, req.user?.email, req.ip);
    res.json({ success: true, config: { enabled: next === 'round_robin', mode: next } });
  } catch (err) {
    sendServerError(res, err);
  }
});

// 3. SALES FORECASTING & CONVERSION DROP-OFF
router.get('/sales-forecast', async (req, res) => {
  try {
    const [stages, deals, installments] = await Promise.all([
      prisma.pipelineStage.findMany({
        where: { tenantId: req.user.tenantId },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        include: { _count: { select: { deals: { where: { tenantId: req.user.tenantId } } } } }
      }),
      prisma.deal.findMany({
        where: { tenantId: req.user.tenantId },
        select: { id: true, amount: true, paidAmount: true, stageId: true, status: true, createdAt: true }
      }),
      prisma.installment.findMany({
        where: { tenantId: req.user.tenantId, paid: false, dueDate: { gte: new Date() } },
        select: { id: true, amount: true, dueDate: true }
      })
    ]);

    const totalDealsCount = deals.length || 1;
    const stageFunnel = stages.map(st => {
      const count = st._count.deals;
      const percentage = Math.round((count / totalDealsCount) * 100);
      return {
        id: st.id,
        name: st.name,
        color: st.color,
        count,
        percentage
      };
    });

    const wonStage = stages.find(s => s.isWon || s.name.toLowerCase().includes('yutildi') || s.name.toLowerCase().includes('yutib'));
    const wonCount = wonStage ? wonStage._count.deals : 0;
    const overallConversionRate = Math.round((wonCount / totalDealsCount) * 100);

    const pendingInstallmentsAmount = installments.reduce((sum, inst) => sum + (inst.amount || 0), 0);
    const activeDealsAmount = deals.filter(d => d.status === 'new').reduce((sum, d) => sum + (d.amount || 0), 0);
    const forecast30Days = Math.round(activeDealsAmount * 0.45 + pendingInstallmentsAmount);

    res.json({
      stageFunnel,
      overallConversionRate,
      metrics: {
        totalDealsCount,
        wonCount,
        activeDealsAmount,
        pendingInstallmentsAmount,
        forecast30Days
      }
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

// 4. (OLIB TASHLANDI) "Avto-xabarlar" — shablonlar tenant.settings'ga yozilardi,
// lekin hech qanday yuboruvchi (Telegram/SMS) ularni o'qimasdi: "FAOL" ko'rinib,
// amalda xabar ketmasdi. Haqiqiy avtomatik xabar kerak bo'lsa — alohida servis.

// 5. (OLIB TASHLANDI) "Rollar bo'yicha cheklovlar matrixi" — bu ikkinchi,
// SOXTA ruxsatlar to'plami edi: tenant.settings'ga yozilardi, lekin hech bir
// marshrut uni o'qimasdi. Haqiqiy ruxsatlar: Sozlamalar → Ruxsatlar
// (src/config/permissions.js, User.allowedSections).



// 7. CLEANUP DATABASE (DELETE OLD CLOSED DEALS AND INACTIVE CLIENTS)
router.get('/cleanup-stats', async (req, res) => {
  try {
    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ error: "Sana parametrini ko'rsatish majburiy" });
    }
    const threshold = new Date(date);
    if (isNaN(threshold.getTime())) {
      return res.status(400).json({ error: "Noto'g'ri sana formati" });
    }

    // Closed deals (won or lost status) created before threshold date
    const dealsBeforeDate = await prisma.deal.findMany({
      where: { tenantId: req.user.tenantId, createdAt: { lt: threshold } },
      select: { id: true, status: true }
    });

    const closedDeals = dealsBeforeDate.filter(d => d.status === 'won' || d.status === 'lost');
    const activeDeals = dealsBeforeDate.filter(d => d.status !== 'won' && d.status !== 'lost');

    const closedDealIds = closedDeals.map(d => d.id);

    // Clients created before threshold date who have no active deals and no debt
    const clientsBeforeDate = await prisma.client.findMany({
      where: { tenantId: req.user.tenantId, createdAt: { lt: threshold } },
      select: {
        id: true,
        debt: true,
        deals: { select: { id: true, status: true } }
      }
    });

    const clientsToDelete = clientsBeforeDate.filter(c => {
      if (c.debt > 0) return false;
      const hasActiveDeals = c.deals.some(d => d.status !== 'won' && d.status !== 'lost');
      if (hasActiveDeals) return false;
      return true;
    });

    res.json({
      thresholdDate: date,
      deals: {
        totalBeforeDate: dealsBeforeDate.length,
        closedBeforeDate: closedDeals.length,
        activeBeforeDate: activeDeals.length,
        toDelete: closedDeals.length
      },
      clients: {
        totalBeforeDate: clientsBeforeDate.length,
        inactiveBeforeDate: clientsToDelete.length,
        activeOrWithDebtBeforeDate: clientsBeforeDate.length - clientsToDelete.length,
        toDelete: clientsToDelete.length
      }
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

router.post('/cleanup', async (req, res) => {
  try {
    const { date } = req.body;
    if (!date) {
      return res.status(400).json({ error: "Sana parametrini ko'rsatish majburiy" });
    }
    const threshold = new Date(date);
    if (isNaN(threshold.getTime())) {
      return res.status(400).json({ error: "Noto'g'ri sana formati" });
    }

    // 1. Find all closed deals to delete
    const dealsToDelete = await prisma.deal.findMany({
      where: {
        tenantId: req.user.tenantId,
        createdAt: { lt: threshold },
        status: { in: ['won', 'lost'] }
      },
      select: { id: true }
    });
    const dealIds = dealsToDelete.map(d => d.id);

    // 2. Find clients to delete (created before date, debt === 0, no active deals, all their deals are being deleted)
    const clientsBeforeDate = await prisma.client.findMany({
      where: { tenantId: req.user.tenantId, createdAt: { lt: threshold } },
      select: {
        id: true,
        debt: true,
        deals: { select: { id: true, status: true } }
      }
    });

    const clientIds = clientsBeforeDate.filter(c => {
      if (c.debt > 0) return false;
      const hasActiveDeals = c.deals.some(d => d.status !== 'won' && d.status !== 'lost');
      if (hasActiveDeals) return false;
      
      const allDealsWillBeDeleted = c.deals.every(d => dealIds.includes(d.id));
      if (!allDealsWillBeDeleted) return false;
      
      return true;
    }).map(c => c.id);

    const tenantId = req.user.tenantId;
    await prisma.$transaction(async (tx) => {
      if (dealIds.length > 0) {
        await tx.task.deleteMany({ where: { dealId: { in: dealIds }, tenantId } });
        await tx.callLog.updateMany({ where: { dealId: { in: dealIds }, tenantId }, data: { dealId: null } });
        await tx.deal.deleteMany({ where: { id: { in: dealIds }, tenantId } });
      }

      if (clientIds.length > 0) {
        await tx.task.deleteMany({ where: { clientId: { in: clientIds }, tenantId } });
        await tx.callLog.updateMany({ where: { clientId: { in: clientIds }, tenantId }, data: { clientId: null } });
        try {
          await tx.instagramMessage.deleteMany({ where: { clientId: { in: clientIds }, tenantId } });
        } catch (e) {}
        await tx.client.deleteMany({ where: { id: { in: clientIds }, tenantId } });
      }
    });

    logAudit('DATABASE_CLEANUP', `Tizim tozalandi. Tanlangan sana: ${date}. O'chirilgan sdelkalar: ${dealIds.length} ta, o'chirilgan mijozlar: ${clientIds.length} ta.`, req.userId, req.user?.email, req.ip);

    res.json({
      success: true,
      message: `Tizim muvaffaqiyatli tozalandi! ${dealIds.length} ta yopilgan sdelka va ${clientIds.length} ta faol bo'lmagan mijoz bazadan o'chirildi.`
    });
  } catch (err) {
    sendServerError(res, err);
  }
});


module.exports = router;
