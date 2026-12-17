const express = require('express')
const prisma = require('../config/database')
const { protect, requireRole, requirePermission, requireSection } = require('../middleware/auth')
// Oy kaliti — MAHALLIY vaqt bo'yicha (ilgari UTC edi: 1-kuni ertalab 05:00
// gacha kiritilgan jarima o'tgan oyga tushardi).
const { monthKey } = require('../utils/dateRange')
const { sendServerError } = require('../utils/response')

const router = express.Router()
router.use(protect)
// Oylik/KPI bo'limi (section) — admin doim, manager cheklanmagan bo'lsa yoki
// bo'lim berilgan bo'lsa. Ilgari butun router admin-only edi: admin manager'ga
// `kpi.edit_salary` bersa ham saqlash 403 qaytarardi (kalit o'lik edi).
// Yozuvlar quyida alohida: marketing-log — admin/manager, oylik/jarima — kpi.* ruxsati.
router.use(requireSection('kpi'))

// ── GET all marketing logs (filterlash mumkin) ──
router.get('/', async (req, res) => {
  try {
    const { days = 30 } = req.query
    const since = new Date()
    since.setDate(since.getDate() - Number(days))

    const logs = await prisma.marketingLog.findMany({
      where: { date: { gte: since }, tenantId: req.user.tenantId },
      orderBy: { date: 'desc' }
    })
    res.json(logs)
  } catch (e) {
    console.error('Marketing GET error:', e)
    res.status(500).json({ message: 'Xatolik' })
  }
})

// ── GET summary (kanal, kunlik, jami) ──
router.get('/summary', async (req, res) => {
  try {
    const { days, filter, startDate, endDate } = req.query
    let where = { tenantId: req.user.tenantId }

    if (filter && filter !== 'all') {
      const now = new Date()
      let start, end = new Date(now)
      if (filter === 'today') {
        start = new Date(now); start.setHours(0,0,0,0); end.setHours(23,59,59,999)
      } else if (filter === 'yesterday') {
        start = new Date(now); start.setDate(start.getDate()-1); start.setHours(0,0,0,0)
        end = new Date(start); end.setHours(23,59,59,999)
      } else if (filter === 'month') {
        start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
        end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      } else if (filter === 'range' && startDate && endDate) {
        start = new Date(startDate); start.setHours(0,0,0,0)
        end = new Date(endDate); end.setHours(23,59,59,999)
      }
      if (start) where.date = { gte: start, lte: end }
    } else if (days) {
      const since = new Date(); since.setDate(since.getDate() - Number(days))
      where.date = { gte: since }
    }

    const logs = await prisma.marketingLog.findMany({
      where,
      orderBy: { date: 'desc' }
    })

    const totalSpent = logs.reduce((s, l) => s + l.spent, 0)
    const totalLeads = logs.reduce((s, l) => s + l.leads, 0)
    const cpl = totalLeads > 0 ? totalSpent / totalLeads : 0

    // By channel
    const byChannel = {}
    logs.forEach(l => {
      if (!byChannel[l.channel]) byChannel[l.channel] = { spent: 0, leads: 0 }
      byChannel[l.channel].spent += l.spent
      byChannel[l.channel].leads += l.leads
    })

    // Last 7 days daily
    const dailyMap = {}
    logs.forEach(l => {
      const d = new Date(l.date).toISOString().split('T')[0]
      if (!dailyMap[d]) dailyMap[d] = { spent: 0, leads: 0 }
      dailyMap[d].spent += l.spent
      dailyMap[d].leads += l.leads
    })

    res.json({
      totalSpent,
      totalLeads,
      cpl,
      byChannel: Object.entries(byChannel).map(([channel, v]) => ({
        channel,
        spent: v.spent,
        leads: v.leads,
        cpl: v.leads > 0 ? v.spent / v.leads : 0
      })).sort((a, b) => b.spent - a.spent),
      daily: Object.entries(dailyMap)
        .map(([date, v]) => ({ date, ...v }))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-14),
      logs: logs.slice(0, 50)
    })
  } catch (e) {
    // Haqiqiy xato — 5xx (ilgari 200 + nollar: marketing xarajati "yo'q" ko'rinardi)
    sendServerError(res, e, "Marketing hisobotini hisoblab bo'lmadi")
  }
})

// ── POST — yangi kun uchun marketing xarajat qo'shish ──
router.post('/', requireRole('admin', 'manager'), async (req, res) => {
  try {
    const { date, channel, campaign, spent, leads, notes } = req.body
    if (!date || !channel) return res.status(400).json({ message: 'date va channel majburiy' })

    const log = await prisma.marketingLog.create({
      data: {
        tenantId: req.user.tenantId,
        date: new Date(date),
        channel: String(channel).trim(),
        campaign: campaign ? String(campaign).trim() : null,
        spent: Number(spent) || 0,
        leads: Number(leads) || 0,
        notes: notes ? String(notes).trim() : null
      }
    })
    res.json(log)
  } catch (e) {
    console.error('Marketing POST error:', e)
    res.status(500).json({ message: 'Xatolik' })
  }
})

// ── PUT — tahrirlash ──
router.put('/:id', requireRole('admin', 'manager'), async (req, res) => {
  try {
    const existing = await prisma.marketingLog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Topilmadi' })

    const { date, channel, campaign, spent, leads, notes } = req.body
    const log = await prisma.marketingLog.update({
      where: { id: Number(req.params.id) },
      data: {
        ...(date && { date: new Date(date) }),
        ...(channel && { channel: String(channel).trim() }),
        campaign: campaign ? String(campaign).trim() : null,
        spent: Number(spent) || 0,
        leads: Number(leads) || 0,
        notes: notes ? String(notes).trim() : null
      }
    })
    res.json(log)
  } catch (e) {
    res.status(500).json({ message: 'Xatolik' })
  }
})

// ── DELETE ──
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const existing = await prisma.marketingLog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Topilmadi' })
    await prisma.marketingLog.delete({ where: { id: Number(req.params.id) } })
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ message: 'Xatolik' })
  }
})

// ═══════════════════════════════════════════════
// HODIMLAR OYLIK / KPI / AVANS
// ═══════════════════════════════════════════════

// Berilgan managerId chindan ham so'rovni yuborayotgan admin bilan bir xil
// tashkilotga tegishli ekanini tekshiradi — aks holda bir kompaniya admini
// boshqa kompaniyaning menejeriga (ID orqali) maosh/avans/jarima yoza olardi.
async function assertManagerInTenant(managerId, tenantId) {
  const manager = await prisma.user.findFirst({ where: { id: managerId, tenantId } })
  return !!manager
}

// GET manager salary + fines + avans
router.get('/salary/:managerId', async (req, res) => {
  try {
    const managerId = Number(req.params.managerId)
    if (!(await assertManagerInTenant(managerId, req.user.tenantId))) {
      return res.status(404).json({ message: 'Menejer topilmadi' })
    }
    const month = req.query.month || monthKey(new Date())

    const salary = await prisma.managerSalary.findFirst({ where: { managerId, tenantId: req.user.tenantId } })
    const fines = await prisma.managerFine.findMany({
      where: { managerId, month, tenantId: req.user.tenantId },
      orderBy: { createdAt: 'desc' }
    })
    res.json({
      baseSalary: salary?.baseSalary || 0,
      advance: salary?.advance || 0,
      fines,
      totalFines: fines.reduce((s, f) => s + f.amount, 0)
    })
  } catch (e) {
    sendServerError(res, e, "Oylik ma'lumotini yuklab bo'lmadi")
  }
})

// POST/PUT base salary + avans (mijoz/admin o'zi sozlaydi)
// Oylik/jarima — KPI moduli (tarifda bo'lmasa 404; router /api/marketing 'dashboard' bilan mount qilingan)
const { requireModule } = require('../config/edition');
router.post('/salary/:managerId', requireModule('kpi'), requirePermission('kpi.edit_salary'), async (req, res) => {
  try {
    const managerId = Number(req.params.managerId)
    if (!(await assertManagerInTenant(managerId, req.user.tenantId))) {
      return res.status(404).json({ message: 'Menejer topilmadi' })
    }

    const existing = await prisma.managerSalary.findFirst({ where: { managerId, tenantId: req.user.tenantId } })
    const data = {}
    if (req.body.baseSalary !== undefined) data.baseSalary = Number(req.body.baseSalary) || 0
    if (req.body.advance !== undefined) data.advance = Number(req.body.advance) || 0
    if (req.body.bonus !== undefined) data.bonus = Number(req.body.bonus) || 0
    if (req.body.kpiBonus !== undefined) data.kpiBonus = Number(req.body.kpiBonus) || 0

    let record
    if (existing) {
      record = await prisma.managerSalary.update({ where: { id: existing.id }, data })
    } else {
      record = await prisma.managerSalary.create({
        data: {
          managerId,
          tenantId: req.user.tenantId,
          baseSalary: data.baseSalary || 0,
          advance: data.advance || 0,
          bonus: data.bonus || 0,
          kpiBonus: data.kpiBonus || 0
        }
      })
    }
    res.json(record)
  } catch (e) {
    res.status(500).json({ message: 'Xatolik' })
  }
})

// POST jarima
router.post('/fine', requireModule('kpi'), requirePermission('kpi.fine'), async (req, res) => {
  try {
    const { managerId, amount, reason, month } = req.body
    if (!managerId || !amount) return res.status(400).json({ message: 'managerId va amount majburiy' })
    if (!(await assertManagerInTenant(Number(managerId), req.user.tenantId))) {
      return res.status(404).json({ message: 'Menejer topilmadi' })
    }
    const fine = await prisma.managerFine.create({
      data: {
        tenantId: req.user.tenantId,
        managerId: Number(managerId),
        amount: Number(amount),
        reason: reason || null,
        month: month || monthKey(new Date())
      }
    })
    res.json(fine)
  } catch (e) {
    res.status(500).json({ message: 'Xatolik' })
  }
})

// DELETE jarima
router.delete('/fine/:id', requireModule('kpi'), requirePermission('kpi.fine'), async (req, res) => {
  try {
    const existing = await prisma.managerFine.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Topilmadi' })
    await prisma.managerFine.delete({ where: { id: Number(req.params.id) } })
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ message: 'Xatolik' })
  }
})

// GET all salaries + fines + avans (for dashboard KPI table)
router.get('/salaries', async (req, res) => {
  try {
    const month = req.query.month || monthKey(new Date())
    const salaries = await prisma.managerSalary.findMany({
      where: { tenantId: req.user.tenantId },
      include: { manager: { select: { id: true, fullName: true, email: true } } }
    })
    const fines = await prisma.managerFine.findMany({ where: { month, tenantId: req.user.tenantId } })

    const result = salaries.map(s => {
      const mgrFines = fines.filter(f => f.managerId === s.managerId)
      return {
        managerId: s.managerId,
        name: s.manager?.fullName || s.manager?.email || 'Noma\'lum',
        email: s.manager?.email || null,
        baseSalary: s.baseSalary,
        advance: s.advance || 0,
        fines: mgrFines,
        totalFines: mgrFines.reduce((sum, f) => sum + f.amount, 0)
      }
    })
    res.json(result)
  } catch (e) {
    sendServerError(res, e, "Jarimalar ro'yxatini yuklab bo'lmadi")
  }
})

module.exports = router
