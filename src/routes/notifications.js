const express = require('express')
const prisma = require('../config/database')
const { protect } = require('../middleware/auth')

const router = express.Router()
router.use(protect)

// Deadline tekshirish va bildirishnoma yaratish
async function checkDeadlines(userId, role, tenantId) {
  const now = new Date()
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000)

  // Faqat 24 soat ichida yoki o'tib ketgan muddatlilar — ilgari tenantning
  // BARCHA muddatli ochiq vazifasi har so'rovda (har sahifada 2 daqiqada)
  // yuklanib, JS'da filtrlanardi.
  const where = {
    tenantId,
    completed: false,
    isArchived: false,
    dueDate: { not: null, lte: in24h }
  }
  if (role !== 'admin') where.assignedToId = userId

  const tasks = await prisma.task.findMany({ where })
  const notifications = []

  for (const task of tasks) {
    let due = new Date(task.dueDate);
    if (task.dueTime) {
      const parts = task.dueTime.split(':');
      if (parts.length === 2) {
        due.setHours(parseInt(parts[0], 10) || 0, parseInt(parts[1], 10) || 0, 0, 0);
      }
    }

    if (due < now) {
      notifications.push({
        id: `overdue-${task.id}`,
        type: 'overdue',
        title: "Vaqti keldi / Muddati o'tdi",
        message: `"${task.title}" vazifasining vaqti keldi (${task.dueTime || '10:00'})`,
        taskId: task.id,
        dueDate: task.dueDate,
        createdAt: due
      })
    } else if (due <= in24h) {
      const timeStr = task.dueTime ? `soat ${task.dueTime} ` : '';
      notifications.push({
        id: `soon-${task.id}`,
        type: 'soon',
        title: 'Yaqinlashmoqda',
        message: `"${task.title}" vazifasi ${due.toLocaleDateString('uz-UZ')} ${timeStr}da tugaydi`,
        taskId: task.id,
        dueDate: task.dueDate,
        createdAt: new Date()
      })
    }
  }

  // "Ko'tarmadi" limitiga yetgan lidlar — mas'ul operatorga va rahbarga
  // (admin). Avtomatik otkaz QILINMAYDI: xodim kartochkada o'zi hal qiladi.
  try {
    const dealSignals = require('../services/dealSignals')
    if (dealSignals.enabled()) {
      const cfg = await dealSignals.getConfig(tenantId)
      const dWhere = {
        tenantId,
        noAnswerStreak: { gte: cfg.noAnswer.limit },
        noAnswerActive: true,
        status: { notIn: ['won', 'lost'] }
      }
      if (role !== 'admin') dWhere.managerId = userId
      const deals = await prisma.deal.findMany({
        where: dWhere,
        select: { id: true, productName: true, noAnswerStreak: true, lastNoAnswerAt: true, client: { select: { name: true } } },
        orderBy: { lastNoAnswerAt: 'desc' },
        take: 50
      })
      for (const d of deals) {
        notifications.push({
          id: `noanswer-${d.id}-${d.noAnswerStreak}`,
          type: 'no_answer',
          title: `${d.noAnswerStreak} marta ko'tarmadi`,
          message: `${d.client?.name || d.productName || 'Mijoz'} — otkazga o'tkazishni ko'rib chiqing`,
          dealId: d.id,
          createdAt: d.lastNoAnswerAt || new Date()
        })
      }
    }
  } catch (_) { /* bildirishnoma ixtiyoriy */ }

  return notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
}

// GET /api/notifications
router.get('/', async (req, res, next) => {
  try {
    const notifications = await checkDeadlines(req.userId, req.user.role, req.user.tenantId)
    // O'qilganlarni session'da saqlash
    const readIds = req.session.readNotifIds || []
    const withRead = notifications.map(n => ({ ...n, read: readIds.includes(n.id) }))
    res.json(withRead)
  } catch (error) { next(error) }
})

// GET /api/notifications/count — faqat badge uchun
router.get('/count', async (req, res, next) => {
  try {
    const notifications = await checkDeadlines(req.userId, req.user.role, req.user.tenantId)
    const readIds = req.session.readNotifIds || []
    const unread = notifications.filter(n => !readIds.includes(n.id)).length
    res.json({ unread })
  } catch (error) { next(error) }
})

// POST /api/notifications/read-all
router.post('/read-all', async (req, res) => {
  try {
    const notifications = await checkDeadlines(req.userId, req.user.role, req.user.tenantId)
    req.session.readNotifIds = notifications.map(n => n.id)
    res.json({ ok: true })
  } catch (e) { res.json({ ok: false }) }
})

// POST /api/notifications/:id/read
router.post('/:id/read', async (req, res) => {
  try {
    const readIds = req.session.readNotifIds || []
    if (!readIds.includes(req.params.id)) {
      readIds.push(req.params.id)
    }
    req.session.readNotifIds = readIds
    res.json({ ok: true })
  } catch (e) { res.json({ ok: false }) }
})

module.exports = router
