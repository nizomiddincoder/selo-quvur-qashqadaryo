/**
 * /api/pipeline-stages  —  Prisma ORM
 */
const express = require('express')
const { protect, requireRole } = require('../middleware/auth')
const prisma = require('../config/database')

const router = express.Router()
// Rang/ikonka/nom/muhimlik — server tomonida tekshiruv (src/middleware/validateStyle.js)
router.use(require('../middleware/validateStyle').validateStyleFields)
router.use(protect)

async function getDefaultPipelineId(tenantId) {
  const p = await prisma.pipeline.findFirst({ where: { isDefault: true, tenantId }, orderBy: [{ order: 'asc' }, { id: 'asc' }] })
    || await prisma.pipeline.findFirst({ where: { tenantId }, orderBy: [{ order: 'asc' }, { id: 'asc' }] })
  return p ? p.id : null
}

async function getStages(pipelineId, tenantId) {
  const where = pipelineId ? { pipelineId: Number(pipelineId), tenantId } : { tenantId }
  return prisma.pipelineStage.findMany({ where, orderBy: [{ order: 'asc' }, { id: 'asc' }] })
}

router.get('/', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId
    const pipelineId = req.query.pipelineId ? Number(req.query.pipelineId) : await getDefaultPipelineId(tenantId)
    res.json(await getStages(pipelineId, tenantId))
  } catch (err) { next(err) }
})

router.post('/', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId
    const { name, color, order, pipelineId } = req.body
    if (!name || !name.trim()) return res.status(400).json({ message: 'Bosqich nomi majburiy' })
    const pid = pipelineId ? Number(pipelineId) : await getDefaultPipelineId(tenantId)
    if (pid) {
      const pipeline = await prisma.pipeline.findFirst({ where: { id: pid, tenantId } })
      if (!pipeline) return res.status(404).json({ message: 'Voronka topilmadi' })
    }
    const agg = await prisma.pipelineStage.aggregate({ _max: { order: true }, where: { pipelineId: pid, tenantId } })
    const ord = order !== undefined ? Number(order) : (agg._max.order || 0) + 1
    const stage = await prisma.pipelineStage.create({
      data: { tenantId, name: name.trim(), color: color || '#5D4037', order: ord, isDefault: false, pipelineId: pid }
    })
    res.status(201).json(stage)
  } catch (err) { next(err) }
})

router.patch('/:id', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const existing = await prisma.pipelineStage.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Bosqich topilmadi' })
    const { name, color, order } = req.body
    const data = {}
    if (name  !== undefined) data.name  = name.trim()
    if (color !== undefined) data.color = color
    if (order !== undefined) data.order = Number(order)
    const stage = await prisma.pipelineStage.update({ where: { id }, data })
    res.json(stage)
  } catch (err) { next(err) }
})

// Bosqichni o'chirish — faqat admin: won/lost hisobotlari va KPI bosqich
// turiga bog'liq (yangi /api/pipelines marshrutlari bilan bir xil qoida).
router.delete('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const existing = await prisma.pipelineStage.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Bosqich topilmadi' })
    // /api/pipelines/:pid/stages/:id bilan BIR XIL qoida: tarixdagi sdelkalar
    // ham sanaladi, bosqich tarixi FK (Restrict) qayta ishlanadi.
    const cnt = await prisma.deal.count({ where: { stageId: id, tenantId: req.user.tenantId, ...prisma.ALL_PERIODS } })
    if (cnt > 0) return res.status(400).json({ message: `Bu bosqichda ${cnt} ta sdelka bor (tarixdagilar bilan). Avval ko'chiring.` })
    await prisma.$transaction([
      prisma.dealStageHistory.updateMany({ where: { fromStageId: id }, data: { fromStageId: null } }),
      prisma.dealStageHistory.deleteMany({ where: { toStageId: id } }),
      prisma.pipelineStage.delete({ where: { id } })
    ])
    res.json({ message: "Bosqich o'chirildi" })
  } catch (err) { next(err) }
})

router.post('/reorder', requireRole('admin', 'manager'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId
    const { ids } = req.body
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ message: 'ids array kerak' })

    // Faqat shu tashkilotga tegishli bosqichlarni qayta tartiblaymiz.
    const ownedStages = await prisma.pipelineStage.findMany({ where: { id: { in: ids.map(Number) }, tenantId }, select: { id: true, pipelineId: true } })
    const ownedIds = new Set(ownedStages.map(s => s.id))
    // Bitta tranzaksiyada — parallel so'rovlar bir xil `order` qiymatlarini qoldirmasin
    await prisma.$transaction(ids.filter(id => ownedIds.has(Number(id))).map((id, i) =>
      prisma.pipelineStage.update({ where: { id: Number(id) }, data: { order: i + 1 } })
    ))
    const pipelineId = ownedStages[0]?.pipelineId ?? await getDefaultPipelineId(tenantId)
    res.json(await getStages(pipelineId, tenantId))
  } catch (err) { next(err) }
})

module.exports = router
module.exports.getStages = getStages
module.exports.getDefaultPipelineId = getDefaultPipelineId
