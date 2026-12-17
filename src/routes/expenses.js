const express = require('express')
const prisma = require('../config/database')
const { protect, requireRole, requireSection, requirePermission } = require('../middleware/auth')
const { notifyDashboard } = require('../utils/liveUpdate');

const router = express.Router()
router.use(protect)
router.use(requireRole('admin', 'manager', 'operator'))
router.use(requireSection('expenses'))

const userSelect = { select: { id: true, fullName: true, email: true, role: true } }

function parseLocalDate(dateStr, isEnd = false) {
  if (!dateStr) return null;
  const str = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const [y, m, d] = str.split('-').map(Number);
    return isEnd ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d, 0, 0, 0, 0);
  }
  const dt = new Date(str);
  if (isNaN(dt.getTime())) return null;
  return dt;
}

// List expenses (with optional category filter)
router.get('/', async (req, res, next) => {
  try {
    const { category, from, to } = req.query
    const tenantId = req.user.tenantId

    const where = { tenantId }
    if (category && category !== 'all') {
      const catMap = {
        office: ['ofis', 'office'],
        ofis: ['ofis', 'office'],
        salary: ['maosh', 'salary'],
        maosh: ['maosh', 'salary'],
        other: ['boshqa', 'other'],
        boshqa: ['boshqa', 'other'],
        marketing: ['marketing'],
        transport: ['transport']
      }
      const inCat = catMap[category] || [category]
      where.category = { in: inCat }
    }
    if (from || to) {
      where.date = {}
      if (from) {
        const fromDate = parseLocalDate(from, false);
        if (fromDate) where.date.gte = fromDate;
      }
      if (to) {
        const toDate = parseLocalDate(to, true);
        if (toDate) where.date.lte = toDate;
      }
    }

    const expenses = await prisma.expense.findMany({
      where,
      include: { createdBy: userSelect },
      orderBy: { date: 'desc' }
    })
    res.json(expenses)
  } catch (error) {
    next(error)
  }
})

// Get expense details
router.get('/:id', async (req, res, next) => {
  try {
    const expense = await prisma.expense.findFirst({
      where: { id: Number(req.params.id), tenantId: req.user.tenantId },
      include: { createdBy: userSelect }
    })
    if (!expense) return res.status(404).json({ message: 'Xarajat topilmadi' })
    res.json(expense)
  } catch (error) {
    next(error)
  }
})

// Kirim tekshiruvi: NaN/manfiy/cheksiz summa Prisma 500 berardi, tavsif va
// kategoriya tur/uzunlik tekshiruvisiz saqlanardi.
function xarajatniTekshir({ description, amount, category }) {
  if (description !== undefined) {
    if (typeof description !== 'string' || !description.trim()) return "Tavsif bo'sh bo'lmasin"
    if (description.length > 500) return 'Tavsif 500 belgidan oshmasin'
  }
  if (amount !== undefined) {
    const n = Number(amount)
    if (!Number.isFinite(n) || n < 0) return "Summa 0 yoki musbat son bo'lishi kerak"
    if (n > 1e13) return 'Summa juda katta'
  }
  if (category !== undefined && category !== null && (typeof category !== 'string' || category.length > 50)) return "Kategoriya noto'g'ri"
  return null
}

// Create expense
router.post('/', requirePermission('expenses.create'), async (req, res, next) => {
  try {
    const { description, amount, category, date } = req.body
    if (!description || amount === undefined) {
      return res.status(400).json({ message: 'Tavsif va summa majburiy' })
    }
    const xato = xarajatniTekshir({ description, amount, category })
    if (xato) return res.status(400).json({ message: xato })

    const parsedDate = parseLocalDate(date, false) || new Date();

    const expense = await prisma.expense.create({
      data: {
        tenantId: req.user.tenantId,
        description: String(description).trim(),
        amount: Number(amount),
        category: (category && String(category).trim()) || 'other',
        date: parsedDate,
        createdById: req.userId
      },
      include: { createdBy: userSelect }
    })
    // Jonli yangilanish: Tahlil bo'limidagi Harajatlar/Sof foyda/Kassa
    // darhol qayta hisoblansin (foydalanuvchi sahifani yangilamasin).
    notifyDashboard(req, 'expense_changed');
    res.status(201).json(expense)
  } catch (error) {
    next(error)
  }
})

// Update expense
router.patch('/:id', requirePermission('expenses.edit'), async (req, res, next) => {
  try {
    const existing = await prisma.expense.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Xarajat topilmadi' })

    const { description, amount, category, date } = req.body
    const xato = xarajatniTekshir({ description, amount, category })
    if (xato) return res.status(400).json({ message: xato })

    const data = {}
    if (description !== undefined) data.description = String(description).trim()
    if (amount !== undefined) data.amount = Number(amount)
    if (category !== undefined) data.category = (category && String(category).trim()) || 'other'
    if (date !== undefined) data.date = parseLocalDate(date, false) || new Date()

    const expense = await prisma.expense.update({
      where: { id: existing.id },
      data,
      include: { createdBy: userSelect }
    })
    notifyDashboard(req, 'expense_changed');
    res.json(expense)
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Xarajat topilmadi' })
    next(error)
  }
})

// Delete expense
router.delete('/:id', requirePermission('expenses.delete'), async (req, res, next) => {
  try {
    const existing = await prisma.expense.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Xarajat topilmadi' })
    await prisma.expense.delete({ where: { id: existing.id } })
    notifyDashboard(req, 'expense_changed');
    res.json({ message: 'Xarajat o\'chirildi' })
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Xarajat topilmadi' })
    next(error)
  }
})

module.exports = router
