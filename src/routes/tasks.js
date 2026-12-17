const express = require('express')
const prisma = require('../config/database')
const { protect, requirePermission, hasPermission } = require('../middleware/auth')
const { sendServerError } = require('../utils/response');
const { loadAccessibleDeal } = require('../utils/dealAccess');
const dealSignals = require('../services/dealSignals');
// Vazifa orqali bosqich o'zgartirish — yagona servis (status/closedAt/tarix/ombor)
const dealStage = require('../services/dealStage');
const { StockError, StageError } = dealStage;

// Vazifa orqali "Ko'tarmadi"ga o'tkazilsa — vazifaning o'zi keyingi qo'ng'iroq:
// sana VA vaqt majburiy (dealSignals, kanban yo'li bilan bir xil qoida).
async function noAnswerNeedsSchedule(req, stageId, dealId, dueDate, dueTime) {
  if (!dealSignals.enabled() || !stageId || !dealId) return null;
  const st = await prisma.pipelineStage.findFirst({ where: { id: Number(stageId), tenantId: req.user.tenantId }, select: { id: true, name: true, kind: true } });
  if (!st || !dealSignals.isNoAnswer(st)) return null;
  if (dueDate && dueTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(dueTime))) return null;
  return "\"Ko'tarmadi\" bosqichiga o'tkazishda keyingi qo'ng'iroq sanasi va vaqtini kiriting";
}

const router = express.Router()
router.use(protect)

const userSelect = { select: { id: true, fullName: true, email: true, role: true } }

// ── SECURITY: vazifaga kirish va kiruvchi qiymatlarni tekshirish ──
// Ro'yxatdagi qoida bilan bir xil: admin — hammasi; qolganlar — o'ziga
// biriktirilgan yoki sdelkasi o'ziniki bo'lgan vazifa. Ilgari GET/PATCH/
// complete/DELETE /:id faqat tenantId bo'yicha tekshirardi (IDOR).
function taskWhere(req, id) {
  const where = { id: Number(id), tenantId: req.user.tenantId };
  if (req.user.role !== 'admin') {
    where.OR = [
      { assignedToId: req.userId },
      { deal: { managerId: req.userId } },
      { deal: { ownerId: req.userId } }
    ];
  }
  return where;
}

const PRIORITIES = ['low', 'normal', 'medium', 'high', 'urgent'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// Vazifa yaratish/tahrirlashdagi xavfli maydonlar:
//  • dealId  — begona sdelkaga vazifa ilib, canAccessDeal'ning "vazifa
//    biriktirilgan" sharti orqali o'sha sdelkani "egallab olish" mumkin edi;
//  • stageId — deals.change_stage ruxsatisiz sdelka bosqichini o'zgartirardi;
//  • assignedToId — boshqa kompaniya foydalanuvchisi ham bo'lishi mumkin edi;
//  • dueTime/priority — erkin satr, keyin HTML'ga tushardi (stored XSS).
async function validateTaskInput(req, body) {
  if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 500)) {
    return 'Sarlavha noto\'g\'ri (500 belgigacha)';
  }
  if (body.dueTime !== undefined && body.dueTime !== null && body.dueTime !== '' &&
      !(typeof body.dueTime === 'string' && HHMM.test(body.dueTime.trim()))) {
    return 'Vaqt HH:MM formatida bo\'lishi kerak';
  }
  if (body.priority !== undefined && body.priority !== null && !PRIORITIES.includes(body.priority)) {
    return 'Muhimlik darajasi noto\'g\'ri';
  }
  if (body.dealId) {
    const deal = await loadAccessibleDeal(body.dealId, req.user);
    if (!deal) return { status: 404, message: 'Sdelka topilmadi' };
  }
  if (body.stageId && !hasPermission(req.user, 'deals.change_stage')) {
    return { status: 403, message: "Sdelka bosqichini o'zgartirishga ruxsatingiz yo'q" };
  }
  if (body.assignedToId) {
    const u = await prisma.user.findFirst({ where: { id: Number(body.assignedToId), tenantId: req.user.tenantId, isActive: true }, select: { id: true } });
    if (!u) return 'Mas\'ul xodim topilmadi';
  }
  // SECURITY: mijoz/kontakt ham shu tenantdan bo'lishi shart — aks holda
  // begona kompaniya mijozining ismi/telefoni vazifa javobida qaytardi (IDOR)
  for (const [f, model] of [['clientId', 'client'], ['contactId', 'contact']]) {
    const v = body[f];
    if (v !== undefined && v !== null && v !== '') {
      const row = await prisma[model].findFirst({ where: { id: Number(v) || 0, tenantId: req.user.tenantId }, select: { id: true } });
      if (!row) return f === 'clientId' ? 'Mijoz topilmadi' : 'Kontakt topilmadi';
    }
  }
  return null;
}
function sendValidation(res, err) {
  if (typeof err === 'string') return res.status(400).json({ message: err });
  return res.status(err.status).json({ message: err.message });
}

// Format task client mapping (combining explicit task client/contact and parent deal client/contact)
function formatTaskClient(t) {
  if (!t) return null;

  // Backwards compatibility: map contact to client
  if (!t.client && t.contact) {
    t.client = {
      id: t.contact.id,
      name: `${t.contact.firstName} ${t.contact.lastName || ''}`.trim(),
      phone: t.contact.phone,
      city: t.contact.city,
      email: t.contact.email,
      company: t.contact.company ? t.contact.company.name : null
    };
  }

  if (t.deal && !t.deal.client && t.deal.contact) {
    t.deal.client = {
      id: t.deal.contact.id,
      name: `${t.deal.contact.firstName} ${t.deal.contact.lastName || ''}`.trim(),
      phone: t.deal.contact.phone,
      city: t.deal.contact.city,
      email: t.deal.contact.email,
      company: t.deal.contact.company ? t.deal.contact.company.name : null
    };
  }

  const finalClient = t.client || t.deal?.client || null;
  return {
    ...t,
    clientId: finalClient ? finalClient.id : null,
    client: finalClient
  };
}

// List tasks
router.get('/', async (req, res) => {
  try {
    const { completed, priority, dealId, mine } = req.query;

    const isAdminAll = (req.user && req.user.role === 'admin' && mine !== 'true');

    const where = isAdminAll
      ? { tenantId: req.user.tenantId }
      : {
          tenantId: req.user.tenantId,
          OR: [
            { assignedToId: req.userId },
            { deal: { managerId: req.userId } },
            { deal: { ownerId: req.userId } }
          ]
        };

    if (completed !== undefined) where.completed = completed === 'true';
    if (priority) where.priority = priority;
    if (dealId) where.dealId = Number(dealId);

    const tasks = await prisma.task.findMany({
      where,
      include: {
        assignedTo: userSelect,
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: {
          include: { company: true }
        },
        deal: {
          select: {
            id: true,
            productName: true,
            amount: true,
            paidAmount: true,
            currency: true,
            status: true,
            notes: true,
            pipelineId: true,
            stageId: true,
            // "Ko'tarmadi" hisoblagichi — navbatda va natija oynasida ko'rinadi
            noAnswerTotal: true,
            noAnswerStreak: true,
            // Bosqich TURI ham qaytadi — sahifa "yutilgan/yo'qotilgan"ni nomidan
            // emas, isWon/isLost/kind belgilaridan biladi (nom evristikasi yo'q)
            stage: { select: { id: true, name: true, color: true, kind: true, isWon: true, isLost: true } },
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: {
              include: { company: true }
            }
          }
        }
      },
      orderBy: [
        { dueDate: 'asc' },
        { createdAt: 'desc' }
      ],
      // Safety cap for the same reason as the Kanban tasks endpoint —
      // an admin viewing "all tasks" here has no upper bound otherwise.
      take: 5000
    });

    res.json(tasks.map(formatTaskClient));
  } catch (error) {
    sendServerError(res, error, 'Vazifalarni yuklashda xatolik');
  }
});

// Get task by ID
router.get('/:id', async (req, res, next) => {
  try {
    const task = await prisma.task.findFirst({
      where: taskWhere(req, req.params.id),
      include: {
        assignedTo: userSelect,
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: {
          include: { company: true }
        },
        deal: {
          include: {
            stage: { select: { id: true, name: true } },
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: {
              include: { company: true }
            }
          }
        }
      }
    })
    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' })
    res.json(formatTaskClient(task))
  } catch (error) { next(error) }
})

// Create task
router.post('/', requirePermission('tasks.create'), async (req, res, next) => {
  try {
    const { title, description, dueDate, dueTime, dealId, assignedToId, priority, clientId, stageId, actionType, result } = req.body
    if (!title) return res.status(400).json({ message: 'Sarlavha majburiy' })
    const invalid = await validateTaskInput(req, req.body)
    if (invalid) return sendValidation(res, invalid)
    const scheduleErr = await noAnswerNeedsSchedule(req, stageId, dealId, dueDate, dueTime)
    if (scheduleErr) return res.status(400).json({ message: scheduleErr, needNextCall: true })

    const task = await prisma.task.create({
      data: {
        tenantId: req.user.tenantId,
        title,
        description: description || null,
        dueDate: (() => {
          if (!dueDate) return null;
          const timeStr = (dueTime && dueTime.trim()) ? dueTime.trim() : '18:00';
          const rawDateStr = typeof dueDate === 'string' ? (dueDate.includes('T') ? dueDate.split('T')[0] : dueDate) : new Date(dueDate).toISOString().split('T')[0];
          const parsed = new Date(rawDateStr + 'T' + timeStr + ':00+05:00');
          return !isNaN(parsed.getTime()) ? parsed : new Date(dueDate);
        })(),
        dueTime: dueTime || '18:00',
        priority: priority || 'medium',
        actionType: actionType || 'Aloqaga chiqish',
        result: result || null,
        dealId: dealId ? Number(dealId) : null,
        clientId: clientId ? Number(clientId) : null,
        contactId: req.body.contactId ? Number(req.body.contactId) : null,
        assignedToId: assignedToId ? Number(assignedToId) : (typeof req.userId === 'number' ? req.userId : null)
      },
      include: {
        assignedTo: userSelect,
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: {
          include: { company: true }
        },
        deal: {
          select: {
            id: true,
            productName: true,
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: {
              include: { company: true }
            }
          }
        }
      }
    })

    // Vazifa yaratildi; bosqich o'tishi yiqilsa (zaxira yo'q va h.k.) vazifa
    // qoladi, javobda ogohlantirish qaytadi.
    let stageWarning = null;
    if (task.dealId) {
      const targetDeal = await prisma.deal.findFirst({ where: { id: task.dealId, tenantId: req.user.tenantId }, include: { stage: true } });
      if (targetDeal) {
        // Biriktirilmagan sdelkani vazifa yaratgan xodim o'ziga oladi
        const claim = (targetDeal.managerId === null && req.userId) ? { managerId: req.userId } : {};
        let moved = false;
        if (stageId && Number(stageId) !== targetDeal.stageId) {
          const newStage = await prisma.pipelineStage.findFirst({ where: { id: Number(stageId), tenantId: req.user.tenantId } });
          if (newStage) {
            // Bosqich o'tishi — yagona servis (status/closedAt/tarix/ombor/signallar)
            try {
              const r = await prisma.$transaction(async (tx) => dealStage.applyStageTransition(tx, {
                tenantId: req.user.tenantId, dealId: targetDeal.id, fromStage: targetDeal.stage, toStage: newStage,
                userId: req.userId, userName: req.user?.fullName || null, source: 'task', createTask: false,
                excludeTaskId: task.id, extraData: claim
              }));
              dealSignals.afterCommit({ tenantId: req.user.tenantId, dealId: targetDeal.id, result: r.signal }).catch(() => {});
              moved = true;
            } catch (e) {
              if (e instanceof StockError || e instanceof StageError) stageWarning = e.message;
              else throw e;
            }
          }
        }
        if (!moved && Object.keys(claim).length) {
          await prisma.deal.update({ where: { id: targetDeal.id }, data: claim }).catch(() => {});
        }

        const broadcast = req.app.get('broadcast');
        if (broadcast && (moved || Object.keys(claim).length)) {
          const fullDeal = await prisma.deal.findFirst({
            where: { id: task.dealId, tenantId: req.user.tenantId },
            include: {
              client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
              manager: userSelect,
              stage: { select: { id: true, name: true, color: true, order: true } },
              installments: { select: { id: true } },
              tasks: { select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true } }
            }
          });
          if (fullDeal) broadcast({ type: 'deal_updated', dealId: task.dealId, deal: fullDeal, tenantId: req.user.tenantId });
        }
      }
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({ type: 'task_created', taskId: task.id, task: formatTaskClient(task), tenantId: req.user.tenantId });
    }

    res.status(201).json({ ...formatTaskClient(task), ...(stageWarning ? { stageWarning } : {}) })
  } catch (error) { next(error) }
})

// Update task
router.patch('/:id', requirePermission('tasks.edit'), async (req, res, next) => {
  try {
    const { title, description, dueDate, dueTime, dealId, assignedToId, priority, completed, clientId, stageId, actionType, result } = req.body

    const ownTask = await prisma.task.findFirst({ where: taskWhere(req, req.params.id), select: { id: true, dealId: true, dueDate: true, dueTime: true } })
    if (!ownTask) return res.status(404).json({ message: 'Vazifa topilmadi' })
    const invalid = await validateTaskInput(req, req.body)
    if (invalid) return sendValidation(res, invalid)
    {
      const effDeal = dealId !== undefined ? dealId : ownTask.dealId
      const effDate = dueDate !== undefined ? dueDate : ownTask.dueDate
      const effTime = dueTime !== undefined ? dueTime : ownTask.dueTime
      const scheduleErr = await noAnswerNeedsSchedule(req, stageId, effDeal, effDate, effTime)
      if (scheduleErr) return res.status(400).json({ message: scheduleErr, needNextCall: true })
    }

    const data = {}
    if (title !== undefined) data.title = title
    if (description !== undefined) data.description = description
    if (dueDate !== undefined || dueTime !== undefined) {
      const rawDate = dueDate !== undefined ? dueDate : null;
      const rawTime = dueTime !== undefined ? dueTime : '18:00';
      if (rawDate) {
        const rawDateStr = typeof rawDate === 'string' ? (rawDate.includes('T') ? rawDate.split('T')[0] : rawDate) : new Date(rawDate).toISOString().split('T')[0];
        const timeStr = (rawTime && rawTime.trim()) ? rawTime.trim() : '18:00';
        const parsed = new Date(rawDateStr + 'T' + timeStr + ':00+05:00');
        data.dueDate = !isNaN(parsed.getTime()) ? parsed : new Date(rawDate);
        data.dueTime = timeStr;
      } else if (dueDate === null || dueDate === '') {
        // Muddatni TOZALASH ham mumkin (ilgari null kelsa hech narsa yozilmasdi)
        data.dueDate = null;
        data.dueTime = null;
      } else if (dueTime !== undefined) {
        data.dueTime = dueTime;
      }
    }
    if (priority !== undefined) data.priority = priority
    if (actionType !== undefined) data.actionType = actionType
    if (result !== undefined) data.result = result
    if (completed !== undefined) {
      data.completed = Boolean(completed)
      data.status = Boolean(completed) ? 'completed' : 'todo'
      // Bajarilgan vaqt — KPI "o'z vaqtida bajarildi" hisobi uchun (ilgari faqat Trello yozardi)
      data.completedAt = Boolean(completed) ? new Date() : null
    }
    if (dealId !== undefined) data.dealId = dealId ? Number(dealId) : null
    if (assignedToId !== undefined) data.assignedToId = assignedToId ? Number(assignedToId) : null
    if (clientId !== undefined) {
      data.clientId = clientId ? Number(clientId) : null
    }
    if (req.body.contactId !== undefined) {
      data.contactId = req.body.contactId ? Number(req.body.contactId) : null
    }

    const existingTask = await prisma.task.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!existingTask) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const task = await prisma.task.update({
      where: { id: Number(req.params.id) },
      data,
      include: {
        assignedTo: userSelect,
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: {
          include: { company: true }
        },
        deal: {
          include: {
            stage: true,
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: {
              include: { company: true }
            }
          }
        }
      }
    });

    // If stageId was provided and dealId exists, check if stage actually changed
    if (stageId && task.dealId) {
      const newStageIdNum = Number(stageId);
      const targetDeal = await prisma.deal.findFirst({
        where: { id: task.dealId, tenantId: req.user.tenantId },
        include: { stage: true }
      });

      if (targetDeal && targetDeal.stageId !== newStageIdNum) {
        const newStage = await prisma.pipelineStage.findFirst({ where: { id: newStageIdNum, tenantId: req.user.tenantId } });
        if (newStage) {
          // Bosqich o'tishi — yagona servis (status/closedAt/tarix/ombor/signallar)
          try {
            const r = await prisma.$transaction(async (tx) => dealStage.applyStageTransition(tx, {
              tenantId: req.user.tenantId, dealId: targetDeal.id, fromStage: targetDeal.stage, toStage: newStage,
              userId: req.userId, userName: req.user?.fullName || null, source: 'task', createTask: false,
              excludeTaskId: task.id
            }));
            dealSignals.afterCommit({ tenantId: req.user.tenantId, dealId: targetDeal.id, result: r.signal }).catch(() => {});
          } catch (e) {
            if (e instanceof StockError || e instanceof StageError) {
              return res.status(e.status || 400).json({ message: e.message, ...(e.requiresTransportExpense ? { requiresTransportExpense: true, dealId: e.dealId } : {}) });
            }
            throw e;
          }

          const broadcast = req.app.get('broadcast');
          if (broadcast) {
            const fullDeal = await prisma.deal.findFirst({
              where: { id: targetDeal.id, tenantId: req.user.tenantId },
              include: {
                client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
                manager: userSelect,
                stage: { select: { id: true, name: true, color: true, order: true } },
                installments: { select: { id: true } },
                tasks: { select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true } }
              }
            });
            if (fullDeal) broadcast({ type: 'deal_updated', dealId: targetDeal.id, deal: fullDeal, tenantId: req.user.tenantId });
          }
        }
      }
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({ type: 'task_updated', taskId: task.id, task: formatTaskClient(task), tenantId: req.user.tenantId });
      if (task.dealId) {
        const fullDeal = await prisma.deal.findFirst({
          where: { id: task.dealId, tenantId: req.user.tenantId },
          include: {
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
            manager: userSelect,
            stage: { select: { id: true, name: true, color: true, order: true } },
            installments: { select: { id: true } },
            tasks: { select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true } }
          }
        });
        if (fullDeal) broadcast({ type: 'deal_updated', dealId: task.dealId, deal: fullDeal, tenantId: req.user.tenantId });
      }
    }

    res.json(formatTaskClient(task))
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Vazifa topilmadi' })
    next(error)
  }
})

// Complete task shortcut
// POST /api/tasks/:id/outcome — qo'ng'iroq natijasi (bitta tugma, to'liq zanjir):
// connected | no_answer | refused | reschedule. Mantiq: src/services/callbackOutcome.js
router.post('/:id/outcome', async (req, res, next) => {
  try {
    const { applyOutcome, OutcomeError } = require('../services/callbackOutcome');
    const task = await prisma.task.findFirst({ where: taskWhere(req, req.params.id) });
    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' });
    const { outcome, note, next, stageId, reason } = req.body || {};
    let out;
    try {
      out = await applyOutcome({ tenantId: req.user.tenantId, user: req.user, userId: req.userId, task, outcome, note, next, stageId, reason });
    } catch (e) {
      if (e instanceof OutcomeError) return res.status(e.status || 400).json({ message: e.message, ...(e.needNext ? { needNext: true } : {}) });
      if (e instanceof StockError || e instanceof StageError || e instanceof dealSignals.SignalError) {
        return res.status(e.status || 400).json({ message: e.message, ...(e.needNextCall ? { needNext: true } : {}) });
      }
      throw e;
    }
    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      try {
        broadcast({ type: 'task_updated', taskId: task.id, tenantId: req.user.tenantId });
        if (out.deal) broadcast({ type: 'deal_updated', dealId: out.deal.id, deal: out.deal, tenantId: req.user.tenantId });
      } catch (_) {}
    }
    res.json({ success: true, task: out.task, nextTask: out.nextTask, deal: out.deal, stageMoved: out.stageMoved, warning: out.warning });
  } catch (error) { next(error) }
})

router.patch('/:id/complete', async (req, res, next) => {
  try {
    const { result } = req.body
    const existingTask = await prisma.task.findFirst({ where: taskWhere(req, req.params.id) });
    if (!existingTask) return res.status(404).json({ message: 'Vazifa topilmadi' });
    const task = await prisma.task.update({
      where: { id: Number(req.params.id) },
      data: { completed: true, status: 'completed', completedAt: new Date(), result: result || 'Bajarildi' },
      include: {
        assignedTo: userSelect,
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
        deal: {
          select: {
            id: true,
            productName: true,
            stageId: true,
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
          }
        }
      }
    });

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({ type: 'task_updated', taskId: task.id, task: formatTaskClient(task), tenantId: req.user.tenantId });
      if (task.dealId) {
        const fullDeal = await prisma.deal.findFirst({
          where: { id: task.dealId, tenantId: req.user.tenantId },
          include: {
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
            manager: userSelect,
            stage: { select: { id: true, name: true, color: true, order: true } },
            installments: { select: { id: true } },
            tasks: { select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true } }
          }
        });
        if (fullDeal) broadcast({ type: 'deal_updated', dealId: task.dealId, deal: fullDeal, tenantId: req.user.tenantId });
      }
    }

    res.json(formatTaskClient(task))
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Vazifa topilmadi' })
    next(error)
  }
})

// Delete task
router.delete('/:id', requirePermission('tasks.delete'), async (req, res, next) => {
  try {
    const task = await prisma.task.findFirst({ where: taskWhere(req, req.params.id) });
    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' });
    await prisma.task.delete({ where: { id: Number(req.params.id) } });

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({ type: 'task_deleted', taskId: Number(req.params.id), tenantId: req.user.tenantId });
      if (task && task.dealId) {
        const fullDeal = await prisma.deal.findFirst({
          where: { id: task.dealId, tenantId: req.user.tenantId },
          include: {
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
            manager: userSelect,
            stage: { select: { id: true, name: true, color: true, order: true } },
            installments: { select: { id: true } },
            tasks: { select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true } }
          }
        });
        if (fullDeal) broadcast({ type: 'deal_updated', dealId: task.dealId, deal: fullDeal, tenantId: req.user.tenantId });
      }
    }

    res.json({ message: "Vazifa o'chirildi" })
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Vazifa topilmadi' })
    next(error)
  }
})

module.exports = router
