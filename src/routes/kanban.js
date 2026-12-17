const express = require('express');
const path = require('path');
const fs = require('fs');
const prisma = require('../config/database');
const { protect, requirePermission, requireSection, hasPermission } = require('../middleware/auth')
// Sdelkaga bog'lash — egalik qoidasi (ilgari tekshirilmasdi: operator begona
// sdelkaga vazifa biriktirib, canAccessDeal orqali unga kirish huquqi olardi — S-21)
const { loadAccessibleDeal } = require('../utils/dealAccess');

// Vazifaga bog'lanayotgan sdelka va mas'ul xodim shu korxonaniki va ruxsatlimi?
async function validateTaskLinks(req, { dealId, assignedToId, clientId, contactId }) {
  const body = { clientId, contactId };
  // SECURITY: mijoz/kontakt ham shu tenantdan bo'lishi shart — aks holda
  // begona kompaniya mijozining ismi/telefoni vazifa javobida qaytardi (IDOR)
  for (const [f, model] of [['clientId', 'client'], ['contactId', 'contact']]) {
    const v = body[f];
    if (v !== undefined && v !== null && v !== '') {
      const row = await prisma[model].findFirst({ where: { id: Number(v) || 0, tenantId: req.user.tenantId }, select: { id: true } });
      if (!row) return f === 'clientId' ? 'Mijoz topilmadi' : 'Kontakt topilmadi';
    }
  }

  if (dealId !== undefined && dealId !== null && dealId !== '') {
    const d = await loadAccessibleDeal(dealId, req.user);
    if (!d) return 'Sdelka topilmadi';
  }
  if (assignedToId !== undefined && assignedToId !== null && assignedToId !== '') {
    const u = await prisma.user.findFirst({ where: { id: Number(assignedToId), tenantId: req.user.tenantId, isActive: true }, select: { id: true } });
    if (!u) return "Mas'ul xodim topilmadi";
  }
  return null;
}
const { sendServerError } = require('../utils/response');

const router = express.Router();
// Rang/ikonka/nom/muhimlik — server tomonida tekshiruv (src/middleware/validateStyle.js)
router.use(require('../middleware/validateStyle').validateStyleFields)
router.use(protect);
// Bo'lim darajasidagi ruxsat — "Trello" bo'limi restriksiya qilingan
// xodim uchun sidebar'da yashirilgani kabi API orqali ham yopiladi.
router.use(requireSection('trello'));

const userSelect = { select: { id: true, fullName: true, name: true, email: true, role: true, avatar: true } };

// Ensure uploads/tasks directory exists
const uploadsDir = path.join(require('../config/persistentDir').UPLOADS_DIR, 'tasks');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function formatTaskClient(t) {
  if (!t) return null;

  if (!t.client && t.contact) {
    t.client = {
      id: t.contact.id,
      name: `${t.contact.firstName} ${t.contact.lastName || ''}`.trim(),
      phone: t.contact.phone,
      phone2: t.contact.phone2 || null,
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
      phone2: t.deal.contact.phone2 || null,
      city: t.deal.contact.city,
      email: t.deal.contact.email,
      company: t.deal.contact.company ? t.deal.contact.company.name : null
    };
  }

  const finalClient = t.client || t.deal?.client || null;

  // Parse labels safely
  let labelsList = [];
  if (t.labels) {
    try {
      labelsList = typeof t.labels === 'string' ? JSON.parse(t.labels) : t.labels;
      if (!Array.isArray(labelsList)) labelsList = [];
    } catch (_) {
      labelsList = t.labels ? [t.labels] : [];
    }
  }

  // Calculate overdue status
  let isOverdue = false;
  if (!t.completed && t.dueDate) {
    const due = new Date(t.dueDate);
    if (t.dueTime) {
      const parts = t.dueTime.split(':');
      if (parts.length === 2) due.setHours(parseInt(parts[0], 10) || 0, parseInt(parts[1], 10) || 0, 0, 0);
    }
    isOverdue = due < new Date();
  }

  // Checklist counts
  const totalChecklist = t.checklists ? t.checklists.length : 0;
  const completedChecklist = t.checklists ? t.checklists.filter(c => c.isCompleted).length : 0;

  return {
    ...t,
    clientId: finalClient ? finalClient.id : null,
    client: finalClient,
    parsedLabels: labelsList,
    isOverdue,
    checklistProgress: {
      total: totalChecklist,
      completed: completedChecklist
    },
    commentsCount: t.comments ? t.comments.length : (t._count?.comments || 0),
    attachmentsCount: t.attachments ? t.attachments.length : (t._count?.attachments || 0)
  };
}

async function logTaskActivity(taskId, userId, action, details = null) {
  try {
    await prisma.taskActivity.create({
      data: {
        taskId,
        userId: userId || null,
        action,
        details: details || null
      }
    });
  } catch (err) {
    console.warn('[Task Activity Log Warning]', err.message);
  }
}

function broadcastTaskEvent(req, type, data) {
  const broadcast = req.app.get('broadcast');
  if (broadcast) {
    broadcast({ type, ...data, tenantId: req.user.tenantId });
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. BOARDS API
// ══════════════════════════════════════════════════════════════════════════════

// GET /api/kanban/boards — List all boards with columns
router.get('/boards', async (req, res) => {
  try {
    let boards = await prisma.taskBoard.findMany({
      where: { tenantId: req.user.tenantId },
      include: {
        columns: {
          orderBy: { order: 'asc' },
          include: {
            _count: {
              select: {
                tasks: {
                  where: { isArchived: false }
                }
              }
            }
          }
        },
        labels: true,
        _count: {
          select: {
            tasks: {
              where: { isArchived: false }
            }
          }
        }
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }]
    });

    // If no boards exist, auto-create default board
    if (boards.length === 0) {
      const defaultBoard = await prisma.taskBoard.create({
        data: {
          tenantId: req.user.tenantId,
          name: 'Asosiy Vazifalar',
          description: 'Kompaniyaning umumiy vazifalar boardi',
          color: '#007AFF',
          icon: 'fa-clipboard-list',
          isDefault: true,
          createdById: req.userId,
          columns: {
            create: [
              { name: 'Yangi', color: '#007AFF', icon: 'fa-inbox', order: 0 },
              { name: 'Jarayonda', color: '#F59E0B', icon: 'fa-spinner', order: 1 },
              { name: 'Kutilmoqda', color: '#8B5CF6', icon: 'fa-clock', order: 2 },
              { name: 'Yakunlandi', color: '#10B981', icon: 'fa-check-circle', order: 3 }
            ]
          }
        },
        include: {
          columns: {
            orderBy: { order: 'asc' },
            include: { _count: { select: { tasks: true } } }
          },
          labels: true,
          _count: { select: { tasks: true } }
        }
      });
      boards = [defaultBoard];
    }

    res.json(boards);
  } catch (error) {
    sendServerError(res, error, 'Boardlarni yuklashda xatolik');
  }
});

// POST /api/kanban/boards — Create new board
router.post('/boards', requirePermission('trello.create'), async (req, res) => {
  try {
    const { name, description, color, icon, defaultColumns } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ message: 'Board nomi majburiy' });

    const cols = (Array.isArray(defaultColumns) && defaultColumns.length > 0)
      ? defaultColumns.map((c, idx) => ({
          name: c.name || `Ustun ${idx + 1}`,
          color: c.color || '#007AFF',
          icon: c.icon || 'fa-circle',
          order: idx
        }))
      : [
          { name: 'Yangi', color: '#007AFF', icon: 'fa-inbox', order: 0 },
          { name: 'Jarayonda', color: '#F59E0B', icon: 'fa-spinner', order: 1 },
          { name: 'Kutilmoqda', color: '#8B5CF6', icon: 'fa-clock', order: 2 },
          { name: 'Yakunlandi', color: '#10B981', icon: 'fa-check-circle', order: 3 }
        ];

    const board = await prisma.taskBoard.create({
      data: {
        tenantId: req.user.tenantId,
        name: name.trim(),
        description: description || null,
        color: color || '#007AFF',
        icon: icon || 'fa-clipboard-list',
        createdById: req.userId,
        columns: { create: cols }
      },
      include: {
        columns: { orderBy: { order: 'asc' } },
        labels: true
      }
    });

    broadcastTaskEvent(req, 'kanban_board_created', { board });
    res.status(201).json(board);
  } catch (error) {
    sendServerError(res, error, 'Board yaratishda xatolik');
  }
});

// PATCH /api/kanban/boards/:id — Update board
router.patch('/boards/:id', requirePermission('trello.edit'), async (req, res) => {
  try {
    const { name, description, color, icon } = req.body;
    const boardId = Number(req.params.id);

    const existingBoard = await prisma.taskBoard.findFirst({ where: { id: boardId, tenantId: req.user.tenantId } });
    if (!existingBoard) return res.status(404).json({ message: 'Board topilmadi' });

    const data = {};
    if (name !== undefined) data.name = name.trim();
    if (description !== undefined) data.description = description;
    if (color !== undefined) data.color = color;
    if (icon !== undefined) data.icon = icon;

    const board = await prisma.taskBoard.update({
      where: { id: boardId },
      data,
      include: { columns: { orderBy: { order: 'asc' } } }
    });

    broadcastTaskEvent(req, 'kanban_board_updated', { board });
    res.json(board);
  } catch (error) {
    sendServerError(res, error, 'Boardni tahrirlashda xatolik');
  }
});

// DELETE /api/kanban/boards/:id — Delete board
router.delete('/boards/:id', requirePermission('trello.delete'), async (req, res) => {
  try {
    const boardId = Number(req.params.id);
    const board = await prisma.taskBoard.findFirst({ where: { id: boardId, tenantId: req.user.tenantId } });
    if (!board) return res.status(404).json({ message: 'Board topilmadi' });
    if (board.isDefault) return res.status(400).json({ message: 'Asosiy boardni o\'chirish mumkin emas' });

    await prisma.taskBoard.delete({ where: { id: boardId } });
    broadcastTaskEvent(req, 'kanban_board_deleted', { boardId });
    res.json({ message: 'Board o\'chirildi' });
  } catch (error) {
    sendServerError(res, error, 'Boardni o\'chirishda xatolik');
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. COLUMNS API
// ══════════════════════════════════════════════════════════════════════════════

// POST /api/kanban/columns — Create column in board
router.post('/columns', requirePermission('trello.create'), async (req, res) => {
  try {
    const { boardId, name, color, icon } = req.body;
    if (!boardId || !name) return res.status(400).json({ message: 'Board ID va ustun nomi majburiy' });

    const parentBoard = await prisma.taskBoard.findFirst({ where: { id: Number(boardId), tenantId: req.user.tenantId } });
    if (!parentBoard) return res.status(404).json({ message: 'Board topilmadi' });

    const maxOrderCol = await prisma.taskColumn.findFirst({
      where: { boardId: Number(boardId) },
      orderBy: { order: 'desc' }
    });
    const nextOrder = maxOrderCol ? maxOrderCol.order + 1 : 0;

    const column = await prisma.taskColumn.create({
      data: {
        boardId: Number(boardId),
        name: name.trim(),
        color: color || '#007AFF',
        icon: icon || 'fa-circle',
        order: nextOrder
      }
    });

    broadcastTaskEvent(req, 'kanban_column_created', { column });
    res.status(201).json(column);
  } catch (error) {
    sendServerError(res, error, 'Ustun yaratishda xatolik');
  }
});

// PATCH /api/kanban/columns/:id — Update column
router.patch('/columns/:id', requirePermission('trello.edit'), async (req, res) => {
  try {
    const { name, color, icon, order } = req.body;
    const colId = Number(req.params.id);

    const existingCol = await prisma.taskColumn.findFirst({ where: { id: colId, board: { tenantId: req.user.tenantId } } });
    if (!existingCol) return res.status(404).json({ message: 'Ustun topilmadi' });

    const data = {};
    if (name !== undefined) data.name = name.trim();
    if (color !== undefined) data.color = color;
    if (icon !== undefined) data.icon = icon;
    if (order !== undefined) data.order = Number(order);

    const column = await prisma.taskColumn.update({
      where: { id: colId },
      data
    });

    broadcastTaskEvent(req, 'kanban_column_updated', { column });
    res.json(column);
  } catch (error) {
    sendServerError(res, error, 'Ustunni tahrirlashda xatolik');
  }
});

// DELETE /api/kanban/columns/:id — Delete column
router.delete('/columns/:id', requirePermission('trello.delete'), async (req, res) => {
  try {
    const colId = Number(req.params.id);
    const { targetColumnId } = req.body;

    const col = await prisma.taskColumn.findFirst({
      where: { id: colId, board: { tenantId: req.user.tenantId } },
      include: { _count: { select: { tasks: true } } }
    });
    if (!col) return res.status(404).json({ message: 'Ustun topilmadi' });

    if (col._count.tasks > 0 && targetColumnId) {
      await prisma.task.updateMany({
        where: { columnId: colId },
        data: { columnId: Number(targetColumnId) }
      });
    }

    await prisma.taskColumn.delete({ where: { id: colId } });
    broadcastTaskEvent(req, 'kanban_column_deleted', { columnId: colId, boardId: col.boardId });
    res.json({ message: 'Ustun o\'chirildi' });
  } catch (error) {
    sendServerError(res, error, 'Ustunni o\'chirishda xatolik');
  }
});

// POST /api/kanban/columns/reorder — Reorder columns
router.post('/columns/reorder', requirePermission('trello.edit'), async (req, res) => {
  try {
    const { columnOrders } = req.body;
    if (!Array.isArray(columnOrders)) return res.status(400).json({ message: 'columnOrders massiv bo\'lishi shart' });

    for (const item of columnOrders) {
      if (item.id !== undefined && item.order !== undefined) {
        await prisma.taskColumn.updateMany({
          where: { id: Number(item.id), board: { tenantId: req.user.tenantId } },
          data: { order: Number(item.order) }
        }).catch(() => {});
      }
    }

    broadcastTaskEvent(req, 'kanban_columns_reordered', { columnOrders });
    res.json({ ok: true });
  } catch (error) {
    sendServerError(res, error, 'Ustunlar tartibini saqlashda xatolik');
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. TASKS CRUD & KANBAN API
// ══════════════════════════════════════════════════════════════════════════════

// GET /api/kanban/tasks — List tasks
router.get('/tasks', async (req, res) => {
  try {
    const {
      boardId,
      columnId,
      completed,
      priority,
      dealId,
      clientId,
      assignedToId,
      mine,
      isArchived,
      search,
      label,
      overdue,
      today
    } = req.query;

    const isAdmin = req.user && req.user.role === 'admin';
    const isManager = req.user && req.user.role === 'manager';

    const where = { tenantId: req.user.tenantId, AND: [] };

    if (!isAdmin && !isManager) {
      // SECURITY: egalik sharti AND ichida — pastdagi qidiruv (search) uni
      // ustidan yozib yuborolmasin (ilgari ikkalasi ham where.OR edi).
      where.AND.push({ OR: [
        { assignedToId: req.userId },
        { createdById: req.userId },
        { deal: { managerId: req.userId } }
      ] });
    } else if (mine === 'true') {
      where.assignedToId = req.userId;
    }

    if (boardId) where.boardId = Number(boardId);
    if (columnId) where.columnId = Number(columnId);
    if (priority) where.priority = String(priority);
    if (dealId) where.dealId = Number(dealId);
    if (clientId) where.clientId = Number(clientId);
    if (assignedToId) where.assignedToId = Number(assignedToId);
    if (isArchived !== undefined) where.isArchived = isArchived === 'true';
    else where.isArchived = false;

    if (completed !== undefined) where.completed = completed === 'true';

    // "Bugun" chipi (views/kanban) — muddati bugungi vazifalar. Ilgari parametr
    // serverda o'qilmasdi va chip barcha vazifalarni ko'rsatardi.
    if (today === 'true') {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const end = new Date(start); end.setDate(end.getDate() + 1);
      where.dueDate = { gte: start, lt: end };
    }
    if (overdue === 'true') {
      where.completed = false;
      where.dueDate = { lt: new Date() };
    }

    if (label) where.labels = { contains: String(label) };

    if (typeof search === 'string' && search.trim()) {
      const q = search.trim();
      where.AND.push({ OR: [
        { title: { contains: q } },
        { description: { contains: q } },
        { client: { name: { contains: q } } },
        { client: { phone: { contains: q } } },
        { deal: { productName: { contains: q } } }
      ] });
    }

    const tasks = await prisma.task.findMany({
      where,
      include: {
        assignedTo: userSelect,
        createdBy: userSelect,
        column: { select: { id: true, name: true, color: true, icon: true, order: true } },
        checklists: { orderBy: { order: 'asc' } },
        comments: { select: { id: true } },
        attachments: { select: { id: true } },
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: { include: { company: true } },
        deal: {
          select: {
            id: true,
            productName: true,
            amount: true,
            status: true,
            pipelineId: true,
            stageId: true,
            stage: { select: { id: true, name: true, color: true } },
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: { include: { company: true } }
          }
        }
      },
      orderBy: [
        { order: 'asc' },
        { dueDate: 'asc' },
        { createdAt: 'desc' }
      ],
      // Safety cap: this endpoint loads a whole board's tasks unpaginated
      // for the Trello-style view. Without a ceiling it gets slower every
      // month as tasks accumulate. If this is ever hit, the board needs
      // real pagination/virtualization instead of a bigger cap.
      take: 5000
    });

    res.json(tasks.map(formatTaskClient));
  } catch (error) {
    sendServerError(res, error, 'Vazifalarni yuklashda xatolik');
  }
});

// GET /api/kanban/tasks/:id — Get single task
router.get('/tasks/:id', async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const task = await prisma.task.findFirst({
      where: { id: taskId, tenantId: req.user.tenantId },
      include: {
        assignedTo: userSelect,
        createdBy: userSelect,
        board: { select: { id: true, name: true, color: true } },
        column: { select: { id: true, name: true, color: true, icon: true } },
        checklists: { orderBy: [{ order: 'asc' }, { id: 'asc' }] },
        comments: {
          include: { user: userSelect },
          orderBy: { createdAt: 'asc' }
        },
        attachments: {
          include: { uploadedBy: userSelect },
          orderBy: { createdAt: 'desc' }
        },
        activities: {
          include: { user: userSelect },
          orderBy: { createdAt: 'desc' },
          take: 25
        },
        client: {
          select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
        },
        contact: { include: { company: true } },
        deal: {
          include: {
            stage: { select: { id: true, name: true, color: true } },
            client: {
              select: { id: true, name: true, company: true, phone: true, phone2: true, city: true }
            },
            contact: { include: { company: true } }
          }
        }
      }
    });

    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' });
    res.json(formatTaskClient(task));
  } catch (error) {
    next(error);
  }
});

// POST /api/kanban/tasks — Create task
router.post('/tasks', requirePermission('trello.create'), async (req, res, next) => {
  try {
    const {
      title,
      description,
      boardId,
      columnId,
      dueDate,
      dueTime,
      dealId,
      clientId,
      contactId,
      assignedToId,
      priority,
      actionType,
      labels,
      reminderMinutes
    } = req.body;

    if (!title || !title.trim()) return res.status(400).json({ message: 'Vazifa sarlavhasi majburiy' });
    const linkErr = await validateTaskLinks(req, { dealId, assignedToId, clientId: req.body.clientId, contactId: req.body.contactId });
    if (linkErr) return res.status(400).json({ message: linkErr });

    let finalBoardId = boardId ? Number(boardId) : null;
    let finalColumnId = columnId ? Number(columnId) : null;

    if (!finalBoardId) {
      const defaultBoard = await prisma.taskBoard.findFirst({ where: { isDefault: true, tenantId: req.user.tenantId }, include: { columns: { orderBy: { order: 'asc' } } } })
        || await prisma.taskBoard.findFirst({ where: { tenantId: req.user.tenantId }, include: { columns: { orderBy: { order: 'asc' } } } });
      if (defaultBoard) {
        finalBoardId = defaultBoard.id;
        if (!finalColumnId && defaultBoard.columns.length > 0) {
          finalColumnId = defaultBoard.columns[0].id;
        }
      }
    } else if (!finalColumnId) {
      const firstCol = await prisma.taskColumn.findFirst({ where: { boardId: finalBoardId }, orderBy: { order: 'asc' } });
      if (firstCol) finalColumnId = firstCol.id;
    }

    let nextOrder = 0;
    if (finalColumnId) {
      const maxOrder = await prisma.task.findFirst({
        where: { columnId: finalColumnId },
        orderBy: { order: 'desc' },
        select: { order: true }
      });
      nextOrder = maxOrder ? maxOrder.order + 1 : 0;
    }

    let labelsStr = null;
    if (labels) {
      labelsStr = typeof labels === 'string' ? labels : JSON.stringify(labels);
    }

    const task = await prisma.task.create({
      data: {
        tenantId: req.user.tenantId,
        title: title.trim(),
        description: description || null,
        boardId: finalBoardId,
        columnId: finalColumnId,
        order: nextOrder,
        priority: priority || 'medium',
        actionType: actionType || 'Aloqaga chiqish',
        dueDate: (dueDate && !isNaN(new Date(dueDate))) ? new Date(dueDate) : null,
        dueTime: dueTime || null,
        reminderMinutes: reminderMinutes ? Number(reminderMinutes) : null,
        labels: labelsStr,
        dealId: dealId ? Number(dealId) : null,
        clientId: clientId ? Number(clientId) : null,
        contactId: contactId ? Number(contactId) : null,
        assignedToId: assignedToId ? Number(assignedToId) : (typeof req.userId === 'number' ? req.userId : null),
        createdById: req.userId
      },
      include: {
        assignedTo: userSelect,
        createdBy: userSelect,
        column: { select: { id: true, name: true, color: true, icon: true } },
        checklists: true,
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
        deal: {
          select: {
            id: true,
            productName: true,
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
          }
        }
      }
    });

    await logTaskActivity(task.id, req.userId, "Vazifa yaratildi", `"${task.title}" yaratildi`);
    broadcastTaskEvent(req, 'kanban_task_created', { taskId: task.id, task: formatTaskClient(task) });

    res.status(201).json(formatTaskClient(task));
  } catch (error) {
    next(error);
  }
});

// PATCH /api/kanban/tasks/:id — Update task details
router.patch('/tasks/:id', requirePermission('trello.edit'), async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const {
      title,
      description,
      boardId,
      columnId,
      dueDate,
      dueTime,
      dealId,
      clientId,
      contactId,
      assignedToId,
      priority,
      completed,
      actionType,
      result,
      labels,
      reminderMinutes,
      isArchived
    } = req.body;

    const oldTask = await prisma.task.findFirst({
      where: { id: taskId, tenantId: req.user.tenantId },
      include: { column: true, assignedTo: true }
    });
    if (!oldTask) return res.status(404).json({ message: 'Vazifa topilmadi' });
    const linkErr = await validateTaskLinks(req, {
      dealId: (dealId !== undefined && Number(dealId) !== oldTask.dealId) ? dealId : undefined,
      assignedToId, clientId: req.body.clientId, contactId: req.body.contactId
    });
    if (linkErr) return res.status(400).json({ message: linkErr });

    const data = {};
    const activityLogs = [];

    if (title !== undefined && title.trim() !== oldTask.title) {
      data.title = title.trim();
      activityLogs.push(`Sarlavha o'zgartirildi: "${data.title}"`);
    }
    if (description !== undefined) data.description = description;
    if (boardId !== undefined) {
      if (boardId) {
        const board = await prisma.taskBoard.findFirst({ where: { id: Number(boardId), tenantId: req.user.tenantId } });
        if (!board) return res.status(400).json({ message: "Doska topilmadi" });
        data.boardId = board.id;
      } else {
        data.boardId = null;
      }
    }
    if (columnId !== undefined) {
      if (columnId) {
        const column = await prisma.taskColumn.findFirst({ where: { id: Number(columnId), board: { tenantId: req.user.tenantId } } });
        if (!column) return res.status(400).json({ message: "Ustun topilmadi" });
        data.columnId = column.id;
      } else {
        data.columnId = null;
      }
    }

    if (dueDate !== undefined) {
      data.dueDate = (dueDate && !isNaN(new Date(dueDate))) ? new Date(dueDate) : null;
      activityLogs.push(`Muddat yangilandi: ${data.dueDate ? data.dueDate.toISOString().slice(0,10) : 'Olib tashlandi'}`);
    }
    if (dueTime !== undefined) data.dueTime = dueTime;
    if (reminderMinutes !== undefined) data.reminderMinutes = reminderMinutes ? Number(reminderMinutes) : null;

    if (priority !== undefined && priority !== oldTask.priority) {
      data.priority = priority;
      activityLogs.push(`Muhimlik darajasi: ${oldTask.priority} → ${priority}`);
    }

    if (actionType !== undefined) data.actionType = actionType;
    if (result !== undefined) data.result = result;

    if (completed !== undefined) {
      data.completed = Boolean(completed);
      data.status = data.completed ? 'completed' : 'todo';
      data.completedAt = data.completed ? new Date() : null;
      activityLogs.push(data.completed ? "Vazifa bajarildi deb belgilandi" : "Vazifa qayta ochildi");
    }

    if (isArchived !== undefined) {
      data.isArchived = Boolean(isArchived);
      activityLogs.push(data.isArchived ? "Vazifa arxivlandi" : "Vazifa arxivdan chiqarildi");
    }

    if (assignedToId !== undefined && assignedToId !== oldTask.assignedToId) {
      data.assignedToId = assignedToId ? Number(assignedToId) : null;
      activityLogs.push("Mas'ul xodim o'zgartirildi");
    }

    if (dealId !== undefined) data.dealId = dealId ? Number(dealId) : null;
    if (clientId !== undefined) data.clientId = clientId ? Number(clientId) : null;
    if (contactId !== undefined) data.contactId = contactId ? Number(contactId) : null;

    if (labels !== undefined) {
      data.labels = typeof labels === 'string' ? labels : JSON.stringify(labels);
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data,
      include: {
        assignedTo: userSelect,
        createdBy: userSelect,
        board: { select: { id: true, name: true, color: true } },
        column: { select: { id: true, name: true, color: true, icon: true } },
        checklists: { orderBy: { order: 'asc' } },
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
        deal: {
          select: {
            id: true,
            productName: true,
            stage: { select: { id: true, name: true } },
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
          }
        }
      }
    });

    for (const log of activityLogs) {
      await logTaskActivity(taskId, req.userId, "Vazifa yangilandi", log);
    }

    broadcastTaskEvent(req, 'kanban_task_updated', { taskId, task: formatTaskClient(updatedTask) });
    res.json(formatTaskClient(updatedTask));
  } catch (error) {
    next(error);
  }
});

// POST /api/kanban/tasks/:id/move — Drag & drop task movement
router.post('/tasks/:id/move', requirePermission('trello.edit'), async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const { columnId, order, completed } = req.body;

    const oldTask = await prisma.task.findFirst({
      where: { id: taskId, tenantId: req.user.tenantId },
      include: { column: true }
    });
    if (!oldTask) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const newColumnId = columnId ? Number(columnId) : oldTask.columnId;
    const targetCol = await prisma.taskColumn.findFirst({ where: { id: newColumnId, board: { tenantId: req.user.tenantId } } });
    if (columnId !== undefined && !targetCol) {
      return res.status(400).json({ message: "Ustun topilmadi" });
    }

    const data = {
      columnId: newColumnId,
      order: order !== undefined ? Number(order) : oldTask.order
    };

    const isColDone = targetCol && (
      targetCol.name.toLowerCase().includes('yakun') ||
      targetCol.name.toLowerCase().includes('bajar') ||
      targetCol.name.toLowerCase().includes('done') ||
      targetCol.name.toLowerCase().includes('tugat')
    );

    if (completed !== undefined) {
      data.completed = Boolean(completed);
      data.status = data.completed ? 'completed' : 'todo';
      data.completedAt = data.completed ? new Date() : null;
    } else if (isColDone) {
      data.completed = true;
      data.status = 'completed';
      data.completedAt = new Date();
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data,
      include: {
        assignedTo: userSelect,
        column: { select: { id: true, name: true, color: true, icon: true } },
        checklists: true,
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
      }
    });

    const oldColName = oldTask.column ? oldTask.column.name : 'Boshqa';
    const newColName = targetCol ? targetCol.name : 'Boshqa';
    if (oldTask.columnId !== newColumnId) {
      await logTaskActivity(taskId, req.userId, "Ustun o'zgartirildi", `"${oldColName}" → "${newColName}"`);
    }

    broadcastTaskEvent(req, 'kanban_task_moved', {
      taskId,
      columnId: newColumnId,
      order: data.order,
      task: formatTaskClient(updatedTask)
    });

    res.json(formatTaskClient(updatedTask));
  } catch (error) {
    next(error);
  }
});

// POST /api/kanban/tasks/:id/archive — Archive task
router.post('/tasks/:id/archive', requirePermission('trello.edit'), async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const task = await prisma.task.findFirst({ where: { id: taskId, tenantId: req.user.tenantId } });
    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const newArchived = !task.isArchived;
    const updated = await prisma.task.update({
      where: { id: taskId },
      data: { isArchived: newArchived }
    });

    await logTaskActivity(taskId, req.userId, newArchived ? "Vazifa arxivlandi" : "Vazifa arxivdan qaytarildi");
    broadcastTaskEvent(req, 'kanban_task_archived', { taskId, isArchived: newArchived });

    res.json({ ok: true, isArchived: newArchived });
  } catch (error) {
    sendServerError(res, error, 'Vazifani arxivlashda xatolik');
  }
});

// DELETE /api/kanban/tasks/:id — Delete task
router.delete('/tasks/:id', requirePermission('trello.delete'), async (req, res, next) => {
  try {
    const taskId = Number(req.params.id);
    const task = await prisma.task.findFirst({ where: { id: taskId, tenantId: req.user.tenantId } });
    if (!task) return res.status(404).json({ message: 'Vazifa topilmadi' });

    // Ilova fayllari ham diskdan o'chiriladi (ilgari vazifa o'chirilsa,
    // fayllar UPLOADS_DIR'da egasiz qolib ketardi)
    const atts = await prisma.taskAttachment.findMany({ where: { taskId }, select: { fileUrl: true } }).catch(() => []);
    await prisma.task.delete({ where: { id: taskId } });
    for (const a of atts) {
      if (a.fileUrl && a.fileUrl.startsWith('/uploads/tasks/')) {
        try { fs.unlinkSync(path.join(uploadsDir, path.basename(a.fileUrl))); } catch (_) {}
      }
    }
    broadcastTaskEvent(req, 'kanban_task_deleted', { taskId });

    res.json({ message: "Vazifa o'chirildi", taskId });
  } catch (error) {
    next(error);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. CHECKLIST API
// ══════════════════════════════════════════════════════════════════════════════

router.post('/tasks/:id/checklist', requirePermission('trello.edit'), async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const { title } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ message: 'Checklist bandi matni majburiy' });

    const parentTask = await prisma.task.findFirst({ where: { id: taskId, tenantId: req.user.tenantId } });
    if (!parentTask) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const maxOrder = await prisma.taskChecklistItem.findFirst({
      where: { taskId },
      orderBy: { order: 'desc' }
    });
    const nextOrder = maxOrder ? maxOrder.order + 1 : 0;

    const item = await prisma.taskChecklistItem.create({
      data: {
        taskId,
        title: title.trim(),
        order: nextOrder
      }
    });

    await logTaskActivity(taskId, req.userId, "Checklist qo'shildi", `"${item.title}"`);
    broadcastTaskEvent(req, 'kanban_task_checklist_updated', { taskId });
    res.status(201).json(item);
  } catch (error) {
    sendServerError(res, error, 'Checklist qo\'shishda xatolik');
  }
});

router.patch('/tasks/:id/checklist/:itemId', requirePermission('trello.edit'), async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const itemId = Number(req.params.itemId);
    const { isCompleted, title, order } = req.body;

    const data = {};
    if (isCompleted !== undefined) data.isCompleted = Boolean(isCompleted);
    if (title !== undefined) data.title = title.trim();
    if (order !== undefined) data.order = Number(order);

    const existingItem = await prisma.taskChecklistItem.findFirst({ where: { id: itemId, task: { tenantId: req.user.tenantId } } });
    if (!existingItem) return res.status(404).json({ message: 'Band topilmadi' });

    const item = await prisma.taskChecklistItem.update({
      where: { id: itemId },
      data
    });

    broadcastTaskEvent(req, 'kanban_task_checklist_updated', { taskId });
    res.json(item);
  } catch (error) {
    sendServerError(res, error, 'Checklistni yangilashda xatolik');
  }
});

router.delete('/tasks/:id/checklist/:itemId', requirePermission('trello.edit'), async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const itemId = Number(req.params.itemId);

    const existingItem = await prisma.taskChecklistItem.findFirst({ where: { id: itemId, task: { tenantId: req.user.tenantId } } });
    if (!existingItem) return res.status(404).json({ message: 'Band topilmadi' });

    await prisma.taskChecklistItem.delete({ where: { id: itemId } });
    broadcastTaskEvent(req, 'kanban_task_checklist_updated', { taskId });
    res.json({ message: 'Checklist bandi o\'chirildi' });
  } catch (error) {
    sendServerError(res, error, 'Checklistni o\'chirishda xatolik');
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 5. COMMENTS API
// ══════════════════════════════════════════════════════════════════════════════

router.post('/tasks/:id/comments', async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ message: 'Sharh matni majburiy' });

    const parentTask = await prisma.task.findFirst({ where: { id: taskId, tenantId: req.user.tenantId } });
    if (!parentTask) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const comment = await prisma.taskComment.create({
      data: {
        taskId,
        userId: req.userId,
        content: content.trim()
      },
      include: { user: userSelect }
    });

    await logTaskActivity(taskId, req.userId, "Sharh yozildi", content.slice(0, 60));
    broadcastTaskEvent(req, 'kanban_task_comment_added', { taskId, comment });
    res.status(201).json(comment);
  } catch (error) {
    sendServerError(res, error, 'Sharh qo\'shishda xatolik');
  }
});

router.delete('/tasks/:id/comments/:commentId', async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const commentId = Number(req.params.commentId);

    const comment = await prisma.taskComment.findFirst({ where: { id: commentId, task: { tenantId: req.user.tenantId } } });
    if (!comment) return res.status(404).json({ message: 'Sharh topilmadi' });

    if (comment.userId !== req.userId && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Faqat sharh egasi yoki admin o\'chira oladi' });
    }

    await prisma.taskComment.delete({ where: { id: commentId } });
    broadcastTaskEvent(req, 'kanban_task_comment_deleted', { taskId, commentId });
    res.json({ message: 'Sharh o\'chirildi' });
  } catch (error) {
    sendServerError(res, error, 'Sharhni o\'chirishda xatolik');
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 6. ATTACHMENTS API
// ══════════════════════════════════════════════════════════════════════════════

router.post('/tasks/:id/attachments', requirePermission('trello.edit'), async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const { fileName, fileData, fileType, fileSize } = req.body;
    if (!fileName || !fileData) return res.status(400).json({ message: 'Fayl nomi va ma\'lumotlari majburiy' });

    const parentTask = await prisma.task.findFirst({ where: { id: taskId, tenantId: req.user.tenantId } });
    if (!parentTask) return res.status(404).json({ message: 'Vazifa topilmadi' });

    const base64Data = fileData.replace(/^data:[^;]+;base64,/, '');
    // SECURITY: Faqat xavfsiz fayl kengaytmalariga ruxsat — aks holda
    // .html/.svg/.js kabi fayllar yuklab, keyin ularga to'g'ridan-to'g'ri
    // havola orqali (/uploads/tasks/...) kirilsa stored-XSS xavfi tug'iladi
    // (xuddi shu qoida src/routes/instagram.js va src/routes/telegramChat.js
    // dagi fayl yuklash endpoint'larida allaqachon qo'llanilgan).
    const ALLOWED_EXTENSIONS = [
      '.jpg', '.jpeg', '.png', '.gif', '.webp',
      '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
      '.mp3', '.ogg', '.mp4', '.zip', '.rar', '.txt', '.csv'
    ];
    let ext = path.extname(fileName || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return res.status(400).json({ message: 'Bu turdagi fayl qabul qilinmaydi' });
    }
    const buffer = Buffer.from(base64Data, 'base64');
    if (buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ message: 'Fayl 10 MB dan katta' });
    }
    if (!require('../utils/fileSniff').matchesExtension(buffer, ext)) {
      return res.status(400).json({ message: 'Fayl mazmuni kengaytmasiga mos emas' });
    }
    // Nom taxmin qilib bo'lmaydigan UUID; o'qish faqat login + tenant
    // tekshiruvi orqali (server.js /uploads/tasks)
    const safeName = `task_${require('crypto').randomUUID()}${ext}`;
    const filePath = path.join(uploadsDir, safeName);

    fs.writeFileSync(filePath, buffer);
    const fileUrl = `/uploads/tasks/${safeName}`;

    const attachment = await prisma.taskAttachment.create({
      data: {
        taskId,
        fileName: fileName.trim(),
        fileUrl,
        fileSize: fileSize ? Number(fileSize) : null,
        fileType: fileType || null,
        uploadedById: req.userId
      },
      include: { uploadedBy: userSelect }
    });

    await logTaskActivity(taskId, req.userId, "Fayl yuklandi", fileName);
    broadcastTaskEvent(req, 'kanban_task_attachment_added', { taskId, attachment });
    res.status(201).json(attachment);
  } catch (error) {
    sendServerError(res, error, 'Fayl yuklashda xatolik');
  }
});

router.delete('/tasks/:id/attachments/:attId', async (req, res) => {
  try {
    const taskId = Number(req.params.id);
    const attId = Number(req.params.attId);

    const att = await prisma.taskAttachment.findFirst({ where: { id: attId, task: { tenantId: req.user.tenantId } } });
    if (!att) return res.status(404).json({ message: 'Fayl topilmadi' });
    // Faqat yuklagan xodim yoki trello.delete ruxsati borlar (ilgari hamma o'chira olardi)
    if (att.uploadedById !== req.userId && !hasPermission(req.user, 'trello.delete')) {
      return res.status(403).json({ message: "Faylni faqat yuklagan xodim yoki o'chirish ruxsati borlar o'chira oladi" });
    }

    // BUG FIX: fayl public/ ichidan emas, UPLOADS_DIR'dan o'chiriladi —
    // production'da (PERSISTENT_DATA_DIR) o'chirilgan ilova diskda va ochiq
    // URL'da qolib ketardi. basename — yo'l bo'ylab chiqib ketish imkonsiz.
    if (att.fileUrl && att.fileUrl.startsWith('/uploads/tasks/')) {
      const localPath = path.join(uploadsDir, path.basename(att.fileUrl));
      try { if (fs.existsSync(localPath)) fs.unlinkSync(localPath); } catch (_) {}
    }

    await prisma.taskAttachment.delete({ where: { id: attId } });
    broadcastTaskEvent(req, 'kanban_task_attachment_deleted', { taskId, attId });
    res.json({ message: 'Fayl o\'chirildi' });
  } catch (error) {
    sendServerError(res, error, 'Faylni o\'chirishda xatolik');
  }
});

module.exports = router;
