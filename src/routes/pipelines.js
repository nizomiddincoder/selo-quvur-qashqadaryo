/**
 * /api/pipelines  —  Prisma ORM
 */
const express = require('express')
const { protect, requireRole } = require('../middleware/auth')
const prisma = require('../config/database')
const stageKinds = require('../config/stageKinds')

const router = express.Router()
// Rang/ikonka/nom/muhimlik — server tomonida tekshiruv (src/middleware/validateStyle.js)
router.use(require('../middleware/validateStyle').validateStyleFields)
router.use(protect)

// (Ilgari bu yerda bitta korxonaning "Nasiya Desco / Ishonch / Baraka" nomli
// bosqichlari NOM bo'yicha yashirilardi — umumiy mahsulotda bunday istisno yo'q.)
router.get('/', async (req, res, next) => {
  try {
    const pipelines = await prisma.pipeline.findMany({
      where: { tenantId: req.user.tenantId },
      include: { stages: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
      orderBy: [{ order: 'asc' }, { id: 'asc' }]
    })
    res.json(pipelines)
  } catch (err) { next(err) }
})

router.get('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const p = await prisma.pipeline.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { stages: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } }
    })
    if (!p) return res.status(404).json({ message: 'Voronka topilmadi' })
    res.json(p)
  } catch (err) { next(err) }
})

router.post('/', requireRole('admin'), async (req, res, next) => {
  try {
    const { name, description, color, kind } = req.body
    if (!name || typeof name !== 'string' || !name.trim()) return res.status(400).json({ message: 'Voronka nomi majburiy' })
    if (name.length > 100) return res.status(400).json({ message: 'Voronka nomi 100 belgidan oshmasin' })
    const { togriKind } = require('../utils/deliveryPipelines')
    if (kind !== undefined && !togriKind(kind)) return res.status(400).json({ message: "Voronka turi noto'g'ri (sales / delivery / nasiya)" })
    const tenantId = req.user.tenantId
    const count = await prisma.pipeline.count({ where: { tenantId } })
    const isDefault = count === 0
    const p = await prisma.pipeline.create({
      data: {
        tenantId,
        name: name.trim(),
        description: description ? String(description).trim().slice(0, 500) : null,
        isDefault,
        kind: togriKind(kind) || 'sales',
        color: color || '#007AFF',
        order: count + 1
      }
    })
    // Standart bosqichlar — MA'NOSI (kind) bilan (src/config/stageKinds.js),
    // nom evristikasiz: hisobotlar, Nasiya va ombor shu belgilarga tayanadi.
    const { defaultStagesFor } = require('../config/stageKinds')
    await prisma.pipelineStage.createMany({
      data: defaultStagesFor(req.tenant).map(st => ({
        tenantId, pipelineId: p.id, name: st.name, kind: st.kind, color: st.color, order: st.order,
        isDefault: st.isDefault, statusType: st.statusType, isWon: st.isWon, isLost: st.isLost
      }))
    })
    const full = await prisma.pipeline.findUnique({
      where: { id: p.id },
      include: { stages: { orderBy: { order: 'asc' } } }
    })
    res.status(201).json(full)
  } catch (err) { next(err) }
})

router.patch('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const tenantId = req.user.tenantId
    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId } })
    if (!existing) return res.status(404).json({ message: 'Voronka topilmadi' })
    const { name, description, color, isDefault, kind } = req.body
    const data = {}
    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim() || name.length > 100) return res.status(400).json({ message: "Voronka nomi 1–100 belgi bo'lishi kerak" })
      data.name = name.trim()
    }
    if (description !== undefined) data.description = description ? String(description).trim().slice(0, 500) : null
    if (color       !== undefined) data.color       = color
    if (kind !== undefined) {
      const { togriKind } = require('../utils/deliveryPipelines')
      if (!togriKind(kind)) return res.status(400).json({ message: "Voronka turi noto'g'ri" })
      data.kind = kind
    }
    if (isDefault !== undefined) {
      if (isDefault) {
        await prisma.pipeline.updateMany({ where: { id: { not: id }, tenantId }, data: { isDefault: false } })
        data.isDefault = true
      } else {
        data.isDefault = false
      }
    }
    const p = await prisma.pipeline.update({
      where: { id }, data,
      include: { stages: { orderBy: { order: 'asc' } } }
    })
    res.json(p)
  } catch (err) { next(err) }
})

router.delete('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    const tenantId = req.user.tenantId
    const existing = await prisma.pipeline.findFirst({ where: { id, tenantId } })
    if (!existing) return res.status(404).json({ message: 'Voronka topilmadi' })
    const total = await prisma.pipeline.count({ where: { tenantId } })
    if (total <= 1) return res.status(400).json({ message: "Yagona voronkani o'chirib bo'lmaydi" })
    // Maqsad voronka: so'rovda berilgan (targetPipelineId) yoki asosiy/birinchi.
    const targetId = Number(req.body && req.body.targetPipelineId) || null
    const other = targetId
      ? await prisma.pipeline.findFirst({ where: { id: targetId, tenantId, NOT: { id } }, include: { stages: { orderBy: { order: 'asc' } } } })
      : await prisma.pipeline.findFirst({ where: { id: { not: id }, tenantId }, orderBy: [{ isDefault: 'desc' }, { order: 'asc' }], include: { stages: { orderBy: { order: 'asc' } } } })
    if (!other) return res.status(400).json({ message: 'Maqsad voronka topilmadi' })
    if (!other.stages.length) return res.status(400).json({ message: `"${other.name}" voronkasida bosqich yo'q — sdelkalarni unga ko'chirib bo'lmaydi` })

    // Sdelkalar maqsad voronkaning MOS bosqichiga (bir xil kind, bo'lmasa
    // birinchi bosqich) ko'chiriladi; tarix saqlanadi. Hammasi BITTA
    // tranzaksiyada. Ilgari: faqat pipelineId almashar, stageId esa o'chirilgan
    // bosqichda qolib NULL bo'lardi — sdelkalar kanbandan "yo'qolardi"; bosqich
    // tarixi (Restrict FK) bo'lsa o'chirish yarim yo'lda 500 bilan yiqilardi.
    const oldStages = await prisma.pipelineStage.findMany({ where: { pipelineId: id, tenantId } })
    const firstTarget = other.stages[0]
    const moved = await prisma.$transaction(async (tx) => {
      let n = 0
      for (const st of oldStages) {
        const target = (st.kind && other.stages.find(s => s.kind === st.kind)) || firstTarget
        const r = await tx.deal.updateMany({
          where: { tenantId, stageId: st.id, ...prisma.ALL_PERIODS },
          data: { pipelineId: other.id, stageId: target.id }
        })
        n += r.count
        // Tarix: fromStage bo'shatiladi, toStage yozuvlari maqsad bosqichga ko'chadi
        await tx.dealStageHistory.updateMany({ where: { fromStageId: st.id }, data: { fromStageId: null } })
        await tx.dealStageHistory.updateMany({ where: { toStageId: st.id }, data: { toStageId: target.id } })
      }
      // Bosqichsiz, lekin shu voronkadagi sdelkalar
      const r2 = await tx.deal.updateMany({ where: { tenantId, pipelineId: id, ...prisma.ALL_PERIODS }, data: { pipelineId: other.id, stageId: firstTarget.id } })
      n += r2.count
      await tx.pipelineStage.deleteMany({ where: { pipelineId: id, tenantId } })
      await tx.pipeline.delete({ where: { id } })
      if (existing.isDefault) await tx.pipeline.update({ where: { id: other.id }, data: { isDefault: true } })
      return n
    })
    res.json({ message: moved ? `Voronka o'chirildi, ${moved} ta sdelka "${other.name}" voronkasiga ko'chirildi` : "Voronka o'chirildi", movedCount: moved, targetPipelineId: other.id })
  } catch (err) { next(err) }
})

router.get('/:id/stages', async (req, res, next) => {
  try {
    const pipeline = await prisma.pipeline.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!pipeline) return res.status(404).json({ message: 'Voronka topilmadi' })
    const stages = await prisma.pipelineStage.findMany({
      where: { pipelineId: pipeline.id },
      orderBy: [{ order: 'asc' }, { id: 'asc' }]
    })
    res.json(stages)
  } catch (err) { next(err) }
})

router.post('/:id/stages', requireRole('admin'), async (req, res, next) => {
  try {
    const pid = Number(req.params.id)
    const tenantId = req.user.tenantId
    const pipeline = await prisma.pipeline.findFirst({ where: { id: pid, tenantId } })
    if (!pipeline) return res.status(404).json({ message: 'Voronka topilmadi' })
    const { name, color, statusType, kind } = req.body
    if (!name || !name.trim()) return res.status(400).json({ message: 'Bosqich nomi majburiy' })
    const finalStatusType = (statusType === 'won' || statusType === 'lost') ? statusType : 'open'
    // Bosqich turi — nomdan mustaqil ma'no. Notanish qiymat null bo'ladi.
    const finalKind = stageKinds.togriKind(kind)
    const agg = await prisma.pipelineStage.aggregate({ _max: { order: true }, where: { pipelineId: pid } })
    const stage = await prisma.pipelineStage.create({
      data: {
        tenantId,
        name: name.trim(),
        color: color || '#007AFF',
        order: (agg._max.order || 0) + 1,
        isDefault: false,
        pipelineId: pid,
        statusType: finalStatusType,
        kind: finalKind,
        isWon: finalStatusType === 'won',
        isLost: finalStatusType === 'lost'
      }
    })
    res.status(201).json(stage)
  } catch (err) { next(err) }
})

router.patch('/:pipelineId/stages/:stageId', requireRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.stageId)
    const existing = await prisma.pipelineStage.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!existing) return res.status(404).json({ message: 'Bosqich topilmadi' })
    const { name, color, order, statusType, kind } = req.body
    const data = {}
    if (name  !== undefined) data.name  = name.trim()
    if (color !== undefined) data.color = color
    if (order !== undefined) data.order = Number(order)
    // Turini o'zgartirish (yoki bo'sh qiymat bilan olib tashlash).
    // Nomni o'zgartirish turga UMUMAN ta'sir qilmaydi — asosiy maqsad shu.
    if (kind !== undefined) data.kind = stageKinds.togriKind(kind)
    if (statusType !== undefined) {
      const finalStatusType = (statusType === 'won' || statusType === 'lost') ? statusType : 'open'
      data.statusType = finalStatusType
      data.isWon = finalStatusType === 'won'
      data.isLost = finalStatusType === 'lost'
    }
    if (!Object.keys(data).length) return res.status(400).json({ message: "Hech narsa o'zgartirilmadi" })
    const stage = await prisma.pipelineStage.update({ where: { id }, data })
    res.json(stage)
  } catch (err) { next(err) }
})

router.delete('/:pipelineId/stages/:stageId', requireRole('admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.stageId)
    const tenantId = req.user.tenantId
    const existing = await prisma.pipelineStage.findFirst({ where: { id, tenantId } })
    if (!existing) return res.status(404).json({ message: 'Bosqich topilmadi' })
    // Yopilgan oy (Tarix) sdelkalari ham sanaladi — aks holda bosqich
    // o'chirilib, ularning stageId'si NULL bo'lib qolardi (ALL_PERIODS).
    const cnt = await prisma.deal.count({ where: { stageId: id, tenantId, ...prisma.ALL_PERIODS } })
    if (cnt > 0) return res.status(400).json({ message: `Bu bosqichda ${cnt} ta sdelka bor (tarixdagilar bilan). Avval ko'chiring.` })

    // deal_stage_history bosqichga ikki tomonlama FK bilan bog'langan, va
    // toStageId majburiy — ya'ni Prisma uni Restrict qiladi. Sdelka bo'lmasa
    // ham, bosqich o'tmishda ishlatilgan bo'lsa delete P2003 bilan yiqilardi
    // (foydalanuvchi "0 sdelka" ko'rib turib "Ichki server xatosi" olardi).
    // fromStageId nullable — uni bo'shatib tarixni saqlaymiz; toStageId'li
    // yozuvlarni esa saqlab qolib bo'lmaydi, ular o'chayotgan bosqichniki.
    const [, removedHistory] = await prisma.$transaction([
      prisma.dealStageHistory.updateMany({ where: { fromStageId: id }, data: { fromStageId: null } }),
      prisma.dealStageHistory.deleteMany({ where: { toStageId: id } }),
      prisma.pipelineStage.delete({ where: { id } })
    ])

    res.json({
      message: removedHistory.count > 0
        ? `Bosqich o'chirildi (${removedHistory.count} ta tarix yozuvi bilan)`
        : "Bosqich o'chirildi"
    })
  } catch (err) { next(err) }
})

router.post('/:id/stages/reorder', requireRole('admin'), async (req, res, next) => {
  try {
    const { ids } = req.body
    if (!Array.isArray(ids)) return res.status(400).json({ message: 'ids kerak' })
    const tenantId = req.user.tenantId
    const pipelineId = Number(req.params.id)
    const pipeline = await prisma.pipeline.findFirst({ where: { id: pipelineId, tenantId } })
    if (!pipeline) return res.status(404).json({ message: 'Voronka topilmadi' })
    // Faqat shu tashkilotga tegishli bosqichlarni qayta tartiblaymiz — aks
    // holda ids ro'yxatiga boshqa tenant'ning stage ID'sini qo'shib, uning
    // bosqich tartibini o'zgartirib qo'yish mumkin edi.
    const ownedStages = await prisma.pipelineStage.findMany({ where: { pipelineId, tenantId }, select: { id: true } })
    const ownedIds = new Set(ownedStages.map(s => s.id))
    await prisma.$transaction(
      ids.filter(id => ownedIds.has(Number(id))).map((id, i) =>
        prisma.pipelineStage.update({
          where: { id: Number(id) },
          data: { order: i + 1 }
        })
      )
    )
    const stages = await prisma.pipelineStage.findMany({
      where: { pipelineId },
      orderBy: { order: 'asc' }
    })
    res.json(stages)
  } catch (err) { next(err) }
})

module.exports = router
