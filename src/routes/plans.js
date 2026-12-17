const express = require('express')
const prisma = require('../config/database')
const { protect, requirePermission } = require('../middleware/auth')
const { sendServerError } = require('../utils/response');

const router = express.Router()
// Rang/ikonka/nom/muhimlik — server tomonida tekshiruv (src/middleware/validateStyle.js)
router.use(require('../middleware/validateStyle').validateStyleFields)
router.use(protect)

// Render plans page
router.get('/', async (req, res, next) => {
  res.render('plans/index', {
    title: 'Rejalar va Eslatmalar — Selo CRM',
    activePage: 'plans',
    user: req.session.user || {}
  })
})

// Get all plans
router.get('/api', async (req, res, next) => {
  try {
    const plans = await prisma.plan.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: 'desc' },
      include: {
        creator: {
          select: { id: true, fullName: true, role: true }
        }
      }
    })
    res.json(plans)
  } catch (error) {
    sendServerError(res, error)
  }
})

// Create plan
router.post('/api', requirePermission('extras.create'), async (req, res, next) => {
  try {
    const { title, description, status, priority, color, dueDate } = req.body
    if (!title) {
      return res.status(400).json({ error: 'Sarlavha kiritilishi shart' })
    }
    const newPlan = await prisma.plan.create({
      data: {
        tenantId: req.user.tenantId,
        title,
        description,
        status: status || 'todo',
        priority: priority || 'medium',
        color: color || '#3b82f6',
        dueDate: dueDate ? new Date(dueDate) : null,
        creatorId: req.userId
      },
      include: {
        creator: {
          select: { id: true, fullName: true, role: true }
        }
      }
    })
    res.json(newPlan)
  } catch (error) {
    sendServerError(res, error)
  }
})

// Update plan
router.patch('/api/:id', requirePermission('extras.edit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const existing = await prisma.plan.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ error: 'Reja topilmadi' })

    const { title, description, status, priority, color, dueDate } = req.body

    const updated = await prisma.plan.update({
      where: { id },
      data: {
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {})
      },
      include: {
        creator: {
          select: { id: true, fullName: true, role: true }
        }
      }
    })
    res.json(updated)
  } catch (error) {
    sendServerError(res, error)
  }
})

// Delete plan
router.delete('/api/:id', requirePermission('extras.delete'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const existing = await prisma.plan.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ error: 'Reja topilmadi' })
    await prisma.plan.delete({ where: { id } })
    res.json({ success: true })
  } catch (error) {
    sendServerError(res, error)
  }
})

module.exports = router
