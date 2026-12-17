const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');
const prisma = require('../config/database');
const { protect, requireRole, requirePermission, hasPermission } = require('../middleware/auth')
const { normalizePhone, extractLast9, getPhoneSearchFilter } = require('../utils/phone');
const { notifyDashboard } = require('../utils/liveUpdate');
const { dealOwnershipWhere } = require('../utils/dealAccess');

const router = express.Router()
// Qarz to'lash muddati — sana (Toshkent kuni). "YYYY-MM-DD" yoki to'liq sana qabul qilinadi.
function dueDateOf(v) {
  const sched = require('../services/nasiyaSchedule');
  const key = sched.dayKey(v);
  return (key && sched.dateOfKey(key)) || null;
};
router.use(protect);

const ownerSelect = { select: { id: true, fullName: true, email: true, role: true } };

// Excel import — yangi kompaniya avvalgi tizimidan ko'chirib olgan mijozlar
// ro'yxatini bir martada yuklashi uchun. Fayl xotirada saqlanadi (diskka
// yozilmaydi), 5MB bilan cheklangan, faqat .xlsx/.xls qabul qilinadi.
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const okExt = /\.(xlsx|xls)$/i.test(file.originalname || '');
    // SECURITY: fayl kengaytmasiga qo'shimcha ravishda MIME type ham
    // tekshiriladi — src/routes/deals.js dagi bilan bir xil qoida.
    const okMime = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'application/octet-stream'
    ].includes(file.mimetype);
    cb(null, okExt && okMime);
  }
});

// GET /api/clients/import-template — to'ldirish uchun namuna Excel fayl
// import-excel bilan bir xil ruxsat (clients.create) — ilgari rolga bog'liq edi,
// ruxsati berilgan operator import qila olardi, lekin shablonni ololmasdi.
router.get('/import-template', requirePermission('clients.create'), (req, res, next) => {
  try {
    const headers = ['Ism', 'Telefon', 'Shahar', 'Kompaniya', 'Email', 'Qarz', 'Izoh'];
    const example = ['Aliyev Vali', '+998901234567', 'Toshkent', 'Vali MCHJ', 'vali@example.com', 0, 'Eski mijoz'];
    const ws = XLSX.utils.aoa_to_sheet([headers, example]);
    ws['!cols'] = headers.map(h => ({ wch: Math.max(h.length + 4, 16) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Mijozlar');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="mijozlar_namuna.xlsx"');
    res.send(buf);
  } catch (error) { next(error); }
});

// POST /api/clients/import-excel — mijozlarni Excel fayldan ommaviy import qilish
router.post('/import-excel', requirePermission('clients.create'), importUpload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'Fayl yuklanmadi (.xlsx yoki .xls kerak)' });

    let rows;
    try {
      const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
    } catch (e) {
      return res.status(400).json({ message: "Faylni o'qib bo'lmadi — .xlsx yoki .xls formatida ekanligiga ishonch hosil qiling" });
    }

    if (!rows.length) return res.status(400).json({ message: "Faylda ma'lumot topilmadi" });
    const canDebtImport = hasPermission(req.user, 'clients.debt');

    // Ustun nomlarini moslashuvchan tarzda tanib olish (katta/kichik harf,
    // ingliz/o'zbek variantlariga chidamli).
    const getCol = (row, ...names) => {
      for (const key of Object.keys(row)) {
        const norm = key.trim().toLowerCase();
        if (names.some(n => n === norm)) return row[key];
      }
      return '';
    };

    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 2; // 1-qator sarlavha, Excel'dagi haqiqiy qator raqami

      const name = String(getCol(row, 'ism', 'name', "ism-familiya", 'fio') || '').trim();
      if (!name) {
        errors.push({ row: rowNum, reason: 'Ism ko\'rsatilmagan' });
        continue;
      }

      const rawPhone = getCol(row, 'telefon', 'phone', 'raqam', 'telefon raqami');
      const cleanPhone = normalizePhone(String(rawPhone || ''));

      if (cleanPhone) {
        const searchOr = getPhoneSearchFilter(cleanPhone);
        if (searchOr.length > 0) {
          const existing = await prisma.client.findFirst({ where: { OR: searchOr, tenantId: req.user.tenantId } });
          if (existing) {
            skipped++;
            continue;
          }
        }
      }

      // Qarz ustuni faqat clients.debt ruxsati bilan olinadi (POST/PATCH bilan bir xil qoida)
      const debtRaw = getCol(row, 'qarz', 'debt');
      const debt = canDebtImport ? Math.max(0, Number(String(debtRaw).replace(/[^\d.]/g, '')) || 0) : 0;

      try {
        await prisma.client.create({
          data: {
            name,
            phone: cleanPhone || null,
            city: String(getCol(row, 'shahar', 'city') || '').trim() || null,
            company: String(getCol(row, 'kompaniya', 'company') || '').trim() || null,
            email: String(getCol(row, 'email', 'email manzili') || '').trim().toLowerCase() || null,
            debt,
            notes: String(getCol(row, 'izoh', 'notes', 'eslatma') || '').trim() || null,
            ownerId: req.userId,
            tenantId: req.user.tenantId
          }
        });
        imported++;
      } catch (e) {
        errors.push({ row: rowNum, reason: e.message });
      }
    }

    res.json({ message: 'Import yakunlandi', imported, skipped, errors });
  } catch (error) { next(error); }
});

// List clients
router.get('/', async (req, res, next) => {
  try {
    const { q, ownerId } = req.query;

    const where = { AND: [{ tenantId: req.user.tenantId }] };

    if (q) {
      const last9 = extractLast9(q);
      const searchOr = [
        { name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { phone2: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } },
        { city: { contains: q, mode: 'insensitive' } }
      ];
      if (last9 && last9.length >= 7) {
        searchOr.push({ phone: { contains: last9 } });
        searchOr.push({ phone2: { contains: last9 } });
      }
      where.AND.push({ OR: searchOr });
    }

    if (ownerId) {
      const oid = Number(ownerId);
      if (Number.isInteger(oid) && oid > 0) where.AND.push({ ownerId: oid });
    }

    // Kartochka (/:id/card) bilan bir xil qoida: "barcha sdelkalar" ruxsati
    // bo'lmagan xodim faqat o'zi egasi bo'lgan yoki o'zi ko'ra oladigan sdelkasi
    // bor mijozlarni ko'radi. Ilgari ro'yxat boshqa xodimlarning mijozlari
    // (ism, telefon)ni ham ko'rsatardi, kartochka esa 404 berardi.
    const ownership = dealOwnershipWhere(req.user);
    if (ownership) {
      where.AND.push({ OR: [{ ownerId: req.user.id }, { deals: { some: ownership } }] });
    }

    // Mijozlar sahifasi: har mijozga xaridlar xulosasi va segmentlar
    // (src/services/clientSegments.js). Boshqa sahifalar (sdelka/kanban
    // tanlovi, Tahlil) oddiy ro'yxatni avvalgidek oladi.
    if (req.query.with === 'summary') {
      const segs = require('../services/clientSegments');
      const sched = require('../services/nasiyaSchedule');
      const { deliveryPipelineIdSet } = require('../utils/deliveryPipelines');
      const ownership = dealOwnershipWhere(req.user);
      const canDebt = hasPermission(req.user, 'clients.debt');
      const [rows, deliveryIds] = await Promise.all([
        prisma.client.findMany({
          where,
          select: {
            id: true, name: true, phone: true, phone2: true, email: true, city: true, company: true,
            createdAt: true, ownerId: true, debt: true, smsOptOut: true, owner: ownerSelect,
            deals: {
              // Hamma davrlar — yopilgan oydagi xarid ham mijozning xaridi
              where: { ...(ownership ? { AND: [ownership] } : {}), ...prisma.ALL_PERIODS },
              select: {
                id: true, productName: true, amount: true, paidAmount: true, currency: true, status: true,
                source: true, createdAt: true, closedAt: true,
                stage: { select: { isWon: true, isLost: true, pipelineId: true } },
                installments: { select: { dueDate: true, amount: true, paidAmount: true, paid: true } }
              }
            }
          },
          orderBy: { createdAt: 'desc' },
          take: 5000
        }),
        deliveryPipelineIdSet(prisma, req.user.tenantId)
      ]);
      const now = new Date();
      const opts = { deliveryIds, today: sched.dayKey(now), now, canDebt };
      const clients = rows.map(({ deals, debt, ...c }) => ({ ...c, summary: segs.summarize({ ...c, debt }, deals, opts) }));
      return res.json({ clients, segments: segs.SEGMENTS, sleepDays: segs.SLEEP_DAYS, canDebt });
    }

    let clients = [];
    try {
      clients = await prisma.client.findMany({
        where,
        include: {
          owner: ownerSelect,
          // Mijoz — kompaniya darajasidagi yozuv, lekin uning sdelkalari
          // egalik qoidasiga bo'ysunadi (begona sdelka summasi chiqmasin).
          deals: { where: dealOwnershipWhere(req.user) || undefined, select: { id: true, productName: true, amount: true, paidAmount: true, status: true } }
        },
        orderBy: { createdAt: 'desc' },
        // Safety cap: same reasoning as the Deals list — unpaginated and
        // otherwise unbounded, gets slower every month as clients accumulate.
        take: 5000
      });
    } catch (queryErr) {
      console.error('[Clients Query Fallback]:', queryErr.message);
      // Zaxira so'rov ham xuddi shu egalik filtri bilan (aks holda xato
      // paytida butun baza ochilib qolardi)
      clients = await prisma.client.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100
      });
    }

    res.json(clients);
  } catch (error) {
    console.error('[Clients List Final Error]:', error);
    res.json([]);
  }
});

// Get client details
// ── GET /api/clients/:id/card — MIJOZ KARTOCHKASI (bitta so'rovda hammasi) ──
// Sdelkalar (bosqich turi, summa, to'langan — DealPayment reestri), nasiya holati
// (jadval bo'yicha kechikish), to'lovlar, vazifalar, qo'ng'iroqlar (AI xulosasi bilan),
// Instagram/Telegram xabarlari va faoliyat tarixi. Egalik: xodim faqat o'zi ko'ra
// oladigan sdelkalarni ko'radi; qarz maydonlari — faqat clients.debt bilan.
router.get('/:id/card', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ message: "Noto'g'ri mijoz" });
    const sched = require('../services/nasiyaSchedule');
    const stageKinds = require('../config/stageKinds');
    const client = await prisma.client.findFirst({ where: { id, tenantId }, include: { owner: ownerSelect } });
    if (!client) return res.status(404).json({ message: 'Mijoz topilmadi' });
    const ownership = dealOwnershipWhere(req.user);
    const deals = await prisma.deal.findMany({
      where: { tenantId, clientId: id, ...(ownership ? { AND: [ownership] } : {}), ...prisma.ALL_PERIODS },
      include: {
        stage: { select: { id: true, name: true, color: true, kind: true, isWon: true, isLost: true } },
        manager: { select: { id: true, fullName: true, email: true } },
        installments: { select: { id: true, dueDate: true, amount: true, paidAmount: true, paid: true } }
      },
      orderBy: { createdAt: 'desc' }, take: 200
    });
    // Xodim bu mijozning birorta sdelkasini ko'ra olmasa va mijoz egasi bo'lmasa — yopiq
    const isOwner = client.ownerId === req.user.id;
    if (req.user.role !== 'admin' && !deals.length && !isOwner && ownership) return res.status(404).json({ message: 'Mijoz topilmadi' });
    const dealIds = deals.map(d => d.id);
    const today = sched.dayKey(new Date());
    const [payments, tasks, calls, ig, tg, activity] = await Promise.all([
      dealIds.length ? prisma.dealPayment.findMany({ where: { tenantId, dealId: { in: dealIds } }, orderBy: { paidAt: 'desc' }, take: 30 }) : [],
      prisma.task.findMany({ where: { tenantId, OR: [{ clientId: id }, ...(dealIds.length ? [{ dealId: { in: dealIds } }] : [])], ...prisma.ALL_PERIODS },
        select: { id: true, title: true, dueDate: true, dueTime: true, completed: true, completedAt: true, result: true, actionType: true, dealId: true, assignedTo: { select: { fullName: true } } },
        orderBy: [{ completed: 'asc' }, { dueDate: 'asc' }], take: 40 }),
      prisma.callLog.findMany({ where: { tenantId, clientId: id }, select: { id: true, type: true, status: true, duration: true, createdAt: true, recordingUrl: true, aiSummary: true, aiSentiment: true, aiScore: true, manager: { select: { fullName: true } } }, orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.instagramMessage.findMany({ where: { tenantId, clientId: id }, select: { id: true, text: true, isOutgoing: true, timestamp: true }, orderBy: { timestamp: 'desc' }, take: 10 }),
      prisma.telegramMessage.findMany({ where: { tenantId, clientId: id }, select: { id: true, text: true, isOutgoing: true, timestamp: true }, orderBy: { timestamp: 'desc' }, take: 10 }),
      dealIds.length ? prisma.activityLog.findMany({ where: { tenantId, dealId: { in: dealIds } }, select: { id: true, action: true, details: true, createdAt: true, dealId: true, user: { select: { fullName: true } } }, orderBy: { createdAt: 'desc' }, take: 40 }) : []
    ]);
    // Jamilar — valyuta bo'yicha alohida (so'm va dollarni qo'shib bo'lmaydi)
    const totals = {};
    const dealRows = deals.map(d => {
      const cur = d.currency || 'UZS';
      const k = stageKinds.kindOf(d.stage);
      const won = !!(d.stage && d.stage.isWon) || d.status === 'won';
      const lost = !!(d.stage && d.stage.isLost) || d.status === 'lost';
      const st = d.installments.length ? sched.status(d, d.installments, today) : null;
      const remaining = won ? Math.max(0, (Number(d.amount) || 0) - (Number(d.paidAmount) || 0)) : 0;
      const t = totals[cur] || (totals[cur] = { currency: cur, bought: 0, paid: 0, remaining: 0, overdue: 0, wonCount: 0 });
      if (won) { t.bought += Number(d.amount) || 0; t.paid += Number(d.paidAmount) || 0; t.remaining += remaining; t.wonCount++; }
      if (st) t.overdue += st.overdueAmount;
      return { id: d.id, productName: d.productName, amount: d.amount, paidAmount: d.paidAmount, currency: cur, createdAt: d.createdAt, closedAt: d.closedAt,
        stage: d.stage ? { name: d.stage.name, color: d.stage.color, kind: k } : null, won, lost, open: !won && !lost,
        manager: d.manager ? (d.manager.fullName || d.manager.email) : null, archived: !!d.closedPeriodId,
        nasiya: st ? { remaining: st.remaining, overdueAmount: st.overdueAmount, overdueDays: st.overdueDays, next: st.next, paidMonths: st.paidMonths, months: st.months } : null };
    });
    const lastTouch = [calls[0] && calls[0].createdAt, ig[0] && ig[0].timestamp, tg[0] && tg[0].timestamp, activity[0] && activity[0].createdAt]
      .filter(Boolean).map(d => new Date(d)).sort((a, b) => b - a)[0] || null;
    const canDebt = hasPermission(req.user, 'clients.debt');
    const out = {
      client: {
        id: client.id, name: client.name, phone: client.phone, phone2: client.phone2, email: client.email, city: client.city, address: client.address,
        company: client.company, notes: client.notes, createdAt: client.createdAt, owner: client.owner ? { id: client.owner.id, name: client.owner.fullName || client.owner.email } : null,
        instagramUsername: client.instagramUsername, telegramUsername: client.telegramUsername, smsOptOut: client.smsOptOut,
        ...(canDebt ? { debt: client.debt, debtDate: client.debtDate ? sched.dayKey(client.debtDate) : null, debtNotes: client.debtNotes } : {})
      },
      stats: { deals: deals.length, open: dealRows.filter(d => d.open).length, won: dealRows.filter(d => d.won).length, lost: dealRows.filter(d => d.lost).length,
        totals: Object.values(totals), lastTouch, openTasks: tasks.filter(t => !t.completed).length, calls: calls.length },
      deals: dealRows,
      payments: payments.map(p => ({ id: p.id, dealId: p.dealId, amount: p.amount, paidAt: p.paidAt, method: p.method, note: p.note, currency: (deals.find(d => d.id === p.dealId) || {}).currency || 'UZS' })),
      tasks, calls,
      messages: [...ig.map(m => ({ ...m, channel: 'instagram' })), ...tg.map(m => ({ ...m, channel: 'telegram' }))].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 12),
      activity,
      can: { edit: hasPermission(req.user, 'clients.edit'), debt: canDebt, task: hasPermission(req.user, 'tasks.create'), deal: hasPermission(req.user, 'deals.create') }
    };
    res.json(out);
  } catch (error) { next(error); }
});

router.get('/:id', async (req, res, next) => {
  try {
    let client = null;
    // F-07: mijoz maydonlari (kompaniya darajasi) hammaga ko'rinadi, lekin
    // ichidagi sdelkalar va qo'ng'iroq yozuvlari (recordingUrl, AI tahlil)
    // faqat egalik qoidasi bo'yicha ruxsat etilganlari qaytariladi.
    const ownership = dealOwnershipWhere(req.user);
    const dealsInclude = { where: ownership || undefined, include: { manager: ownerSelect, stage: true } };
    const callWhere = ownership
      ? { OR: [{ managerId: req.user.id }, { deal: { is: ownership } }] }
      : undefined;
    try {
      client = await prisma.client.findFirst({
        where: { id: Number(req.params.id), tenantId: req.user.tenantId },
        include: {
          owner: ownerSelect,
          deals: dealsInclude,
          callLogs: { where: callWhere, orderBy: { createdAt: 'desc' }, take: 20 }
        }
      });
    } catch (dbErr) {
      // Fallback if callLogs relation is missing from generated client
      client = await prisma.client.findFirst({
        where: { id: Number(req.params.id), tenantId: req.user.tenantId },
        include: {
          owner: ownerSelect,
          deals: dealsInclude
        }
      });
    }
    if (!client) return res.status(404).json({ message: 'Mijoz topilmadi' });
    res.json(client);
  } catch (error) {
    next(error);
  }
});

// Create client
router.post('/', requirePermission('clients.create'), async (req, res, next) => {
  try {
    const { name, phone, phone2, email, notes, city, debt, debtDate, debtNotes, company } = req.body;
    const canDebt = hasPermission(req.user, 'clients.debt');
    if (!name) return res.status(400).json({ message: 'Mijoz ismi majburiy' });

    const cleanPhone = normalizePhone(phone);
    const cleanPhone2 = normalizePhone(phone2);

    // Duplicate check by normalized phone
    if (cleanPhone || cleanPhone2) {
      const searchOr = [
        ...getPhoneSearchFilter(cleanPhone),
        ...getPhoneSearchFilter(cleanPhone2)
      ];
      if (searchOr.length > 0) {
        const existing = await prisma.client.findFirst({
          where: { OR: searchOr, tenantId: req.user.tenantId }
        });
        if (existing) {
          return res.status(400).json({ message: 'Ushbu telefon raqamiga ega mijoz allaqachon mavjud!' });
        }
      }
    }

    const client = await prisma.client.create({
      data: {
        name: name.trim(),
        phone: cleanPhone || null,
        phone2: cleanPhone2 || null,
        email: email ? email.trim().toLowerCase() : null,
        notes: notes || null,
        city: city || null,
        company: (typeof company === 'string' && company.trim()) ? company.trim().slice(0, 120) : null,
        // Qarz maydonlari faqat `clients.debt` ruxsati bilan (PATCH bilan bir xil qoida)
        debt: canDebt ? Math.max(0, Number(debt) || 0) : 0,
        debtDate: canDebt && debtDate ? dueDateOf(debtDate) : null,
        debtNotes: canDebt && debtNotes ? String(debtNotes).slice(0, 500) : null,
        ownerId: req.userId,
        tenantId: req.user.tenantId
      },
      include: {
        owner: ownerSelect
      }
    });

    res.status(201).json(client);
  } catch (error) {
    next(error);
  }
});

// Update client
router.patch('/:id', requirePermission('clients.edit'), async (req, res, next) => {
  try {
    const { name, phone, phone2, email, notes, city, debt, debtDate, debtNotes, company } = req.body;
    const clientId = Number(req.params.id);

    // Qarz maydonlari — alohida `clients.debt` ruxsati (katalogda bor edi, lekin
    // hech qayerda tekshirilmasdi: `clients.edit` bilan qarzni 0 qilish mumkin edi)
    if ((debt !== undefined || debtDate !== undefined || debtNotes !== undefined) && !hasPermission(req.user, 'clients.debt')) {
      return res.status(403).json({ message: "Qarzdorlikni o'zgartirishga ruxsatingiz yo'q", permission: 'clients.debt' });
    }

    const cleanPhone = phone !== undefined ? normalizePhone(phone) : undefined;
    const cleanPhone2 = phone2 !== undefined ? normalizePhone(phone2) : undefined;

    // Duplicate check if phone changes
    if (cleanPhone || cleanPhone2) {
      const searchOr = [
        ...(cleanPhone ? getPhoneSearchFilter(cleanPhone) : []),
        ...(cleanPhone2 ? getPhoneSearchFilter(cleanPhone2) : [])
      ];
      if (searchOr.length > 0) {
        const existing = await prisma.client.findFirst({
          where: {
            OR: searchOr,
            id: { not: clientId },
            tenantId: req.user.tenantId
          }
        });
        if (existing) {
          return res.status(400).json({ message: 'Ushbu telefon raqami boshqa mijozga tegishli!' });
        }
      }
    }

    const data = {};
    if (name !== undefined) data.name = name.trim();
    if (phone !== undefined) data.phone = cleanPhone || null;
    if (phone2 !== undefined) data.phone2 = cleanPhone2 || null;
    if (email !== undefined) data.email = email ? email.trim().toLowerCase() : null;
    if (notes !== undefined) data.notes = notes || null;
    if (city !== undefined) data.city = city || null;
    if (company !== undefined) data.company = (typeof company === 'string' && company.trim()) ? company.trim().slice(0, 120) : null;
    if (debt !== undefined) data.debt = Math.max(0, Number(debt) || 0); // manfiy qarz Kassani buzardi
    if (debtDate !== undefined) data.debtDate = debtDate ? dueDateOf(debtDate) : null;
    if (debtNotes !== undefined) data.debtNotes = debtNotes || null;

    const existingClient = await prisma.client.findFirst({ where: { id: clientId, tenantId: req.user.tenantId } });
    if (!existingClient) return res.status(404).json({ message: 'Mijoz topilmadi' });

    const client = await prisma.client.update({
      where: { id: clientId },
      data,
      include: { owner: ownerSelect }
    });

    // Qarz summasi o'zgargan bo'lsa, Tahlildagi "Qarzdorlar" va "Kassa"
    // darhol qayta hisoblansin (masalan Qarzdorlar bo'limida "Yopish"
    // bosilganda sahifani qo'lda yangilash shart bo'lmasin).
    if (debt !== undefined && Number(debt) !== Number(existingClient.debt || 0)) {
      notifyDashboard(req, 'debt_changed', { clientId });
    }

    res.json(client);
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Mijoz topilmadi' });
    next(error);
  }
});

// Delete client
router.delete('/:id', requirePermission('clients.delete'), async (req, res, next) => {
  try {
    const clientId = Number(req.params.id);

    const existingClient = await prisma.client.findFirst({ where: { id: clientId, tenantId: req.user.tenantId } });
    if (!existingClient) return res.status(404).json({ message: 'Mijoz topilmadi' });

    if ((Number(existingClient.debt) || 0) > 0) {
      return res.status(400).json({ message: "Mijozda yopilmagan qarz bor — avval qarzni yoping (Qarzdorlik bo'limi)." });
    }
    const dealCount = await prisma.deal.count({ where: { clientId, tenantId: req.user.tenantId } });
    if (dealCount > 0) {
      return res.status(400).json({
        message: `Bu mijozga ${dealCount} ta sdelka biriktirilgan. Avval sdelkalarni o'chiring yoki boshqa mijozga o'tkazing.`
      });
    }
    // Yopilgan oylardagi (Tarix) sdelkalar ham mijozga bog'langan: mijoz
    // o'chirilsa ular "egasiz" qolib, o'tgan oylar hisobotida kim sotib
    // olgani yo'qolardi.
    const archivedCount = await prisma.deal.count({ where: { clientId, tenantId: req.user.tenantId, closedPeriodId: { not: null } } });
    if (archivedCount > 0) {
      return res.status(400).json({
        message: `Bu mijozning tarixda (yopilgan oylarda) ${archivedCount} ta sdelkasi bor — o'chirib bo'lmaydi.`
      });
    }

    await prisma.client.delete({ where: { id: clientId } });
    res.json({ message: 'Mijoz o\'chirildi' });
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Mijoz topilmadi' });
    next(error);
  }
});

module.exports = router;
