const express = require('express') // v2 fixed
const multer = require('multer')
const XLSX = require('xlsx')
const prisma = require('../config/database')
const stageKinds = require('../config/stageKinds')
const { protect, requireRole, requirePermission, hasPermission } = require('../middleware/auth')
const { normalizePhone, extractLast9, getPhoneSearchFilter } = require('../utils/phone')
// Nasiya jadvali ↔ paidAmount — nasiya.js bilan BITTA formula
const { notifyDashboard } = require('../utils/liveUpdate')
const { resolveNasiyaPipeline } = require('../utils/deliveryPipelines')
const { parseProduct, togriMiqdor } = require('../utils/product')

// Avtomatik to'lov eslatmasi vazifalarining belgisi (sarlavha bo'yicha emas)
const NASIYA_REMINDER_ACTION = 'Nasiya eslatma'
class InstallmentError extends Error {}

const router = express.Router()

// "Sdelka shu bosqichda ombordan yechiladimi?", "bosqich qaysi holatni
// bildiradi?" — endi src/services/dealStage.js (statusForStage,
// isShippingStage, isCallbackStage): faqat bosqich bayroqlari/kind bo'yicha,
// nomga qaralmaydi.



const dealFields = require('../config/dealFields');

// Korxona "Qo'lda kiritish" orqali qo'shgan maydonlar qiymatini
// sozlamaga solishtirib tozalaydi va majburiylarini tekshiradi.
// Turga to'g'ri kelmagan qiymat tashlanadi; sozlamada yo'q kalitlar
// (lead-forma savol-javoblari) cheklangan holda saqlanadi — dealFields.js.
async function qoldaMaydonlar(req, kirim) {
  try {
    if (!kirim || typeof kirim !== 'object' || Array.isArray(kirim)) return { qiymat: null, xato: null };
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user?.tenantId || 1 } });
    const cfg = dealFields.oqi(settings && settings.dealFormConfig);
    const qiymat = dealFields.qiymatlarniTozala(cfg, kirim);
    const xato = dealFields.majburiylarniTekshir(cfg, qiymat);
    return { qiymat: Object.keys(qiymat).length ? JSON.stringify(qiymat) : null, xato };
  } catch (e) {
    return { qiymat: null, xato: null };   // sozlama o'qilmasa sdelka bloklanmasin
  }
}

async function validateMandatoryFields(req, body, isUpdate = false) {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user?.tenantId || 1 } });
    if (!settings || !settings.mandatoryFields) return null;
    // Formadan olib tashlangan maydonni majburiy deb talab qilib bo'lmaydi —
    // aks holda korxona "Shahri"ni yashirsa, sdelka umuman saqlanmay qolardi.
    const formCfg = dealFields.oqi(settings.dealFormConfig);
    // Faqat katalogda mavjud HAQIQIY maydonlar majburiy bo'la oladi. Notanish
    // yoki eskirgan kalit (masalan bazaga qolib ketgan ichki flag) hech qachon
    // sdelka yaratishni bloklamaydi — aks holda umuman savdo qilib bo'lmasdi.
    const RUXSAT_ETILGAN = new Set([...dealFields.barchaKalitlar(), 'deadline']);
    const fields = settings.mandatoryFields.split(',').map(f => f.trim())
      .filter(Boolean)
      .filter(f => RUXSAT_ETILGAN.has(f))
      // Formadan olib tashlangan (ko'rinmaydigan) maydonni majburiy qilib bo'lmaydi.
      .filter(f => f === 'deadline' || dealFields.korinadi(formCfg, f));

    // Yorliqlar bevosita maydonlar katalogidan olinadi — ro'yxat va tekshiruv
    // hech qachon ayri tushib qolmaydi.
    const labels = { deadline: 'Mijoz oladigan vaqt' };
    for (const g of dealFields.katalog()) for (const f of g.fields) labels[f.key] = f.label;

    let client = null;
    if (body.clientId) {
      client = await prisma.client.findFirst({ where: { id: Number(body.clientId), tenantId: req.user?.tenantId } }).catch(() => null);
    }

    for (const field of fields) {
      let value = body[field];
      if (field === 'contactPhone') value = body.contactPhone || body.phone || client?.phone;
      if (field === 'contactName') value = body.contactName || body.name || client?.name;
      if (field === 'city') value = body.city || client?.city;
      if (field === 'source') value = body.source || client?.source || 'oddiy';

      const isFieldPassed = req.body[field] !== undefined ||
        (field === 'contactPhone' && (req.body.contactPhone !== undefined || req.body.phone !== undefined || client?.phone)) ||
        (field === 'contactName' && (req.body.contactName !== undefined || req.body.name !== undefined || client?.name));

      if (!isUpdate || isFieldPassed) {
        if (value === undefined || value === null || String(value).trim() === '' || (field === 'amount' && isNaN(Number(value)))) {
          return `${labels[field] || field} to'ldirilishi majburiy`;
        }
      }
    }
  } catch (e) {
    console.error('Validation error:', e);
  }
  return null;
}

// Bosqich o'tishi, status/closedAt, ombor harakati — yagona servis.
const dealStage = require('../services/dealStage');
const { StockError, StageError } = dealStage;

router.use(protect)

// NOTE: /fix-unclaim o'chirildi — autentifikatsiyasiz ishlayotgan xavfli debug script edi

// Excel import — yangi kompaniya avvalgi tizimidan ko'chirib olgan
// sdelkalar (savdo tarixi) ro'yxatini bir martada yuklashi uchun.
const dealsImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const okExt = /\.(xlsx|xls)$/i.test(file.originalname || '');
    // SECURITY: fayl kengaytmasiga qo'shimcha ravishda MIME type ham tekshiriladi.
    // Zararli fayllar to'g'ri kengaytma bilan yuborilishi mumkin.
    const okMime = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
      'application/vnd.ms-excel',                                         // .xls
      'application/octet-stream'                                          // ba'zi browserlar generic yuboradi
    ].includes(file.mimetype);
    cb(null, okExt && okMime);
  }
});

// GET /api/deals/import-template — to'ldirish uchun namuna Excel fayl
router.get('/import-template', requireRole('admin', 'manager'), (req, res, next) => {
  try {
    const headers = ['Mijoz ismi', 'Telefon', 'Shahar', 'Mahsulot nomi', 'Summa', "To'langan", 'Bosqich', 'Sana', 'Izoh'];
    const example = ['Aliyev Vali', '+998901234567', 'Toshkent', 'Konditsioner', 3500000, 3500000, 'Yutilgan', '2026-01-15', 'Eski tizimdan ko\'chirilgan'];
    const ws = XLSX.utils.aoa_to_sheet([headers, example]);
    ws['!cols'] = headers.map(h => ({ wch: Math.max(h.length + 4, 16) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sdelkalar');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="sdelkalar_namuna.xlsx"');
    res.send(buf);
  } catch (error) { next(error); }
});

// POST /api/deals/import-excel — sdelkalarni Excel fayldan ommaviy import qilish.
// Har bir qatordagi mijoz telefon raqami bo'yicha qidiriladi — topilsa
// mavjud Client'ga bog'lanadi, topilmasa yangisi yaratiladi (Excel'dan
// mijozlar import qilishdagi bilan bir xil naqsh). "Bosqich" ustuni
// tanlangan tizimning standart voronkasidagi bosqich nomiga (katta-kichik
// harfga sezgir emas) moslashtiriladi; topilmasa yoki bo'sh qoldirilsa,
// voronkaning birinchi bosqichi ishlatiladi.
router.post('/import-excel', requirePermission('deals.create'), dealsImportUpload.single('file'), async (req, res, next) => {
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

    const tenantId = req.user.tenantId;

    let defaultPipeline = await prisma.pipeline.findFirst({ where: { isDefault: true, tenantId } });
    if (!defaultPipeline) defaultPipeline = await prisma.pipeline.findFirst({ where: { tenantId } });
    if (!defaultPipeline) return res.status(400).json({ message: "Tizimda hech qanday voronka topilmadi — avval Sozlamalar bo'limida voronka yarating" });

    const stages = await prisma.pipelineStage.findMany({
      where: { pipelineId: defaultPipeline.id, tenantId },
      orderBy: { order: 'asc' }
    });
    if (!stages.length) return res.status(400).json({ message: "Tanlangan voronkada bosqichlar topilmadi" });
    const defaultStage = stages[0];

    const getCol = (row, ...names) => {
      for (const key of Object.keys(row)) {
        const norm = key.trim().toLowerCase();
        if (names.some(n => n === norm)) return row[key];
      }
      return '';
    };

    // Holat — bosqich bayroqlaridan (yagona qoida: src/services/dealStage.js)
    const resolveStatus = (stage) => dealStage.statusForStage(stage);

    let imported = 0;
    let skipped = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 2;

      const clientName = String(getCol(row, 'mijoz ismi', 'mijoz', 'ism', 'name') || '').trim();
      const rawPhone = getCol(row, 'telefon', 'phone', 'raqam', 'telefon raqami');
      const productName = String(getCol(row, 'mahsulot nomi', 'mahsulot', 'product') || '').trim();

      if (!clientName) { errors.push({ row: rowNum, reason: "Mijoz ismi ko'rsatilmagan" }); continue; }
      const cleanPhone = normalizePhone(String(rawPhone || ''));
      if (!cleanPhone) { errors.push({ row: rowNum, reason: "Telefon raqami noto'g'ri yoki ko'rsatilmagan" }); continue; }
      if (!productName) { errors.push({ row: rowNum, reason: "Mahsulot nomi ko'rsatilmagan" }); continue; }

      try {
        const searchOr = getPhoneSearchFilter(cleanPhone);
        let client = searchOr.length
          ? await prisma.client.findFirst({ where: { OR: searchOr, tenantId } })
          : null;

        if (!client) {
          client = await prisma.client.create({
            data: {
              name: clientName,
              phone: cleanPhone,
              city: String(getCol(row, 'shahar', 'city') || '').trim() || null,
              tenantId,
              ownerId: req.userId
            }
          });
        }

        const stageRaw = String(getCol(row, 'bosqich', 'stage') || '').trim().toLowerCase();
        const stage = stageRaw
          ? (stages.find(s => s.name.toLowerCase() === stageRaw) || defaultStage)
          : defaultStage;

        const amountRaw = getCol(row, 'summa', 'amount', 'narx');
        const amount = Number(String(amountRaw).replace(/[^\d.-]/g, '')) || 0;
        const paidRaw = getCol(row, "to'langan", 'tolangan', 'paid', "to'langan summa");
        const paidAmount = Number(String(paidRaw).replace(/[^\d.-]/g, '')) || 0;

        const dateRaw = getCol(row, 'sana', 'date', 'yaratilgan sana');
        let createdAt;
        if (dateRaw instanceof Date) createdAt = dateRaw;
        else if (dateRaw && !isNaN(new Date(dateRaw))) createdAt = new Date(dateRaw);

        const notes = String(getCol(row, 'izoh', 'notes', 'eslatma') || '').trim() || null;

        const importStatus = resolveStatus(stage);
        // Import ham tarix yozadi — "Yutilgan"ga kim/qachon o'tkazgani Excel
        // orqali kelgan sdelkalarda ham ko'rinsin.
        await prisma.$transaction(async (tx) => {
          const created = await tx.deal.create({
            data: {
              tenantId,
              productName,
              title: productName,
              amount,
              paidAmount,
              quantity: togriMiqdor(getCol(row, 'miqdor', 'soni', 'quantity', 'qty', 'dona')) || parseProduct(productName).qty || 1,
              status: importStatus,
              closedAt: importStatus === 'new' ? null : (createdAt || new Date()),
              clientId: client.id,
              stageId: stage.id,
              pipelineId: defaultPipeline.id,
              managerId: req.userId,
              notes,
              source: 'import',
              ...(createdAt ? { createdAt } : {})
            }
          });
          await tx.dealStageHistory.create({
            data: { tenantId, dealId: created.id, fromStageId: null, toStageId: stage.id, changedById: req.userId, changedAt: createdAt || new Date() }
          });
        });
        imported++;
      } catch (e) {
        errors.push({ row: rowNum, reason: e.message });
      }
    }

    res.json({ message: 'Import yakunlandi', imported, skipped, errors });
  } catch (error) { next(error); }
});

const managerSelect = { select: { id: true, fullName: true, email: true, role: true } }
const stageSelect = { select: { id: true, name: true, color: true, order: true, statusType: true, kind: true, isWon: true, isLost: true, pipelineId: true } }
// Mijoz maydonlari — javoblarda ikki xil to'plam ishlatiladi (qisqa ro'yxat / to'liq kartochka)
const clientSelectShort = { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true, address: true, debtDate: true } }
const clientSelectFull = { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true, address: true, companyPhone: true, companyEmail: true, companyWebsite: true, companyAddress: true, email: true } }

// Yozuv darajasidagi kirish qoidasi — src/utils/dealAccess.js (yagona manba).
const { canAccessDeal, loadAccessibleDeal, dealOwnershipWhere } = require('../utils/dealAccess');
const dealPayments = require('../services/dealPayments');
const dealTariffs = require('../config/dealTariffs');
const edition = require('../config/edition');
const currency = require('../services/currency');
const dealSignals = require('../services/dealSignals');

// Lid signallari ("Ko'tarmadi" hisoblagichi) yangilagan maydonlarni javobga qo'shish
const SIGNAL_FIELDS = { firstResponseAt: true, firstResponseVia: true, noAnswerTotal: true, noAnswerStreak: true, lastNoAnswerAt: true, noAnswerActive: true };
async function withSignalFields(db, deal) {
  if (!deal || !dealSignals.enabled()) return deal;
  const f = await db.deal.findUnique({ where: { id: deal.id }, select: SIGNAL_FIELDS }).catch(() => null);
  return f ? Object.assign(deal, f) : deal;
}
// Keyingi qo'ng'iroq talabi — tushunarli 400 javob (brauzer sana/vaqt oynasini ochadi)
function sendSignalError(res, e) {
  return res.status(e.status || 400).json({ message: e.message, needNextCall: !!e.needNextCall });
}

// Yangi sdelka valyutasi: so'ralgani (to'g'ri bo'lsa), aks holda kompaniyaning
// asosiy valyutasi. Modul yo'q tarifda — avvalgidek ('UZS' standart).
async function resolveDealCurrency(tenantId, requested) {
  // Modul yo'q tarifda sdelka DOIM so'mda: ilgari so'ralgan har qanday satr
  // ("USD") saqlanib, $500 hisobotlarda 500 so'm bo'lib yig'ilardi.
  if (!currency.enabled()) return 'UZS';
  if (currency.isSupported(requested)) return requested;
  return currency.reportCurrency(tenantId);
}
const { logAudit } = require('../middleware/auditLog');

// SECURITY: sdelkaning ichki resurslari (/:id/activity, /installments,
// /expenses, /ai-insights) ham sdelkaning o'ziga qo'llanadigan egalik
// qoidasidan o'tadi. Ilgari faqat tenantId tekshirilardi — operator
// begona sdelkaning to'lov jadvalini almashtirib, izohlarini o'chira olardi.
async function requireDealAccess(req, res, next) {
  try {
    const deal = await loadAccessibleDeal(req.params.id, req.user);
    if (!deal) return res.status(404).json({ message: 'Sdelka topilmadi' });
    req.accessibleDeal = deal;
    next();
  } catch (e) { next(e); }
}

function getCallbackDueTime(customTime, deadline) {
  if (customTime && typeof customTime === 'string' && customTime.includes(':')) {
    return customTime.trim();
  }
  if (deadline) {
    const d = new Date(deadline);
    if (!isNaN(d.getTime())) {
      const h = String(d.getHours()).padStart(2, '0');
      const m = String(d.getMinutes()).padStart(2, '0');
      if (h !== '00' || m !== '00') return `${h}:${m}`;
    }
  }
  const now = new Date();
  now.setHours(now.getHours() + 1);
  const pad = n => String(n).padStart(2, '0');
  const m = now.getMinutes() < 30 ? '00' : '30';
  return `${pad(now.getHours())}:${m}`;
}

async function logActivity(dealId, userId, action, details, tenantId) {
  try {
    await prisma.activityLog.create({ data: { action, details, dealId, userId, tenantId: tenantId || 1 } })
  } catch (e) { /* ignore */ }
}

// List deals
router.get('/', async (req, res, next) => {
  try {
    const { status, managerId, clientId, stageId, pipelineId, q } = req.query
    const where = { tenantId: req.user.tenantId }
    if (status) where.status = status
    if (clientId) where.clientId = Number(clientId)
    if (stageId) where.stageId = Number(stageId)

    if (managerId) {
      const mNum = Number(managerId);
      const managerCond = [
        { managerId: mNum },
        { ownerId: mNum },
        { tasks: { some: { assignedToId: mNum } } }
      ];
      if (!where.AND) where.AND = [];
      where.AND.push({ OR: managerCond });
    }

    // pipelineId filter: find stageIds belonging to that pipeline
    if (pipelineId) {
      try {
        const pipe = await prisma.pipeline.findFirst({
          where: { id: Number(pipelineId), tenantId: req.user.tenantId },
          select: { name: true }
        });
        const stageRows = await prisma.pipelineStage.findMany({
          where: { pipelineId: Number(pipelineId), tenantId: req.user.tenantId },
          select: { id: true, name: true }
        });
        const stageIds = stageRows.map(r => r.id);
        
        if (pipe && pipe.name.toLowerCase().includes('zakaz')) {
          const yetibBordiStage = stageRows.find(r => r.name.toLowerCase().includes('bordi'));
          if (yetibBordiStage) {
            const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
            if (!where.AND) where.AND = [];
            where.AND.push({ stageId: { in: stageIds } });
            where.AND.push({
              OR: [
                { stageId: { not: yetibBordiStage.id } },
                {
                  stageId: yetibBordiStage.id,
                  updatedAt: { gte: oneDayAgo }
                }
              ]
            });
          } else {
            if (!where.AND) where.AND = [];
            where.AND.push({ stageId: { in: stageIds } });
          }
        } else {
          // AND sifatida — ilgari `where.stageId` ustidan yozilib, UI
          // doim ikkalasini yuborgani uchun "Bosqich" filtri ishlamasdi.
          if (!where.AND) where.AND = [];
          where.AND.push({ stageId: { in: stageIds } });
        }
      } catch(e) { /* ignore, show all */ }
    }

    // Kim qaysi sdelkani ko'radi — yagona qoida (utils/dealAccess.js): admin
    // va "barcha sdelkalarni ko'rish" ruxsati borlar — hammasini; qolganlar —
    // o'ziniki, biriktirilmagan va o'ziga vazifa berilganini. (Ilgari qoida
    // shu yerda alohida yozilgan edi va yangi ruxsatni bilmasdi.)
    const ownership = dealOwnershipWhere(req.user);
    if (ownership) {
      if (!where.AND) where.AND = [];
      where.AND.push(ownership);
    }

    if (q) {
      const rawSearch = q.trim();
      const searchLower = rawSearch.toLowerCase();
      const cleanDigits = rawSearch.replace(/\D/g, ''); // Extract digits for phone search (e.g. 901234567)
      const cleanId = searchLower.startsWith('#') ? searchLower.substring(1) : searchLower;
      const idNum = Number(cleanId);
      const isPostgres = process.env.DATABASE_URL && (process.env.DATABASE_URL.startsWith('postgres://') || process.env.DATABASE_URL.startsWith('postgresql://'));
      const mode = isPostgres ? 'insensitive' : undefined;

      const searchConditions = [
        { productName: { contains: searchLower, mode } },
        { city: { contains: searchLower, mode } },
        { notes: { contains: searchLower, mode } },
        { driverPhone: { contains: searchLower, mode } },
        { tags: { contains: searchLower, mode } },
        { warehouse: { contains: searchLower, mode } },
        { client: { name: { contains: searchLower, mode } } },
        { client: { phone: { contains: searchLower, mode } } },
        { client: { phone2: { contains: searchLower, mode } } },
        { manager: { fullName: { contains: searchLower, mode } } },
        { owner: { fullName: { contains: searchLower, mode } } }
      ];

      if (!isNaN(idNum) && idNum > 0) {
        searchConditions.push({ id: idNum });
      }

      if (cleanDigits.length >= 3) {
        searchConditions.push({ contactPhone: { contains: cleanDigits, mode } });
        searchConditions.push({ driverPhone: { contains: cleanDigits, mode } });
        searchConditions.push({ client: { phone: { contains: cleanDigits, mode } } });
        searchConditions.push({ client: { phone2: { contains: cleanDigits, mode } } });
      }

      if (!where.AND) where.AND = [];
      where.AND.push({ OR: searchConditions });
    }

    const includeFields = {
      client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true, address: true, companyPhone: true, companyEmail: true, companyWebsite: true, companyAddress: true, email: true } },
      contact: { include: { company: true } },
      company: true,
      manager: managerSelect,
      owner: managerSelect,
      stage: stageSelect,
      installments: { select: { id: true } },
      tasks: {
        select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true }
      }
    };

    let deals = [];
    let totalCount = 0;
    // SECURITY: butun musbat son — `?page=0.5` / `?limit=1.5` Prisma xatosini
    // keltirib chiqarib, pastdagi zaxira so'rovga (filtrsiz) tushirardi.
    const pageNum = Math.max(0, parseInt(req.query.page, 10) || 0);
    const limitNum = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

    try {
      if (pageNum > 0) {
        totalCount = await prisma.deal.count({ where });
        deals = await prisma.deal.findMany({
          where,
          include: includeFields,
          orderBy: { createdAt: 'desc' },
          skip: (pageNum - 1) * limitNum,
          take: limitNum
        });
      } else {
        // SAFETY CAP: the Kanban view calls this without page/limit params
        // expecting "all deals in view" (needed to render every card in
        // every column). Without a ceiling this becomes an unbounded query
        // with a heavy include (client/contact/company/manager/tasks/
        // installments) that gets slower every month as data grows, and
        // can eventually time out or exhaust server memory under load.
        // 5000 comfortably covers real usage today; if it's ever hit, that
        // view needs real pagination/virtualization, not a bigger cap.
        const UNPAGINATED_SAFETY_CAP = 5000;
        deals = await prisma.deal.findMany({
          where,
          include: includeFields,
          orderBy: { createdAt: 'desc' },
          take: UNPAGINATED_SAFETY_CAP
        });
        if (deals.length === UNPAGINATED_SAFETY_CAP) {
          console.warn(`[Deals List] Safety cap of ${UNPAGINATED_SAFETY_CAP} hit for query`, JSON.stringify(where));
        }
      }
    } catch (queryErr) {
      console.error('[Prisma Deals Query Error - Fallback Triggered]:', queryErr.message);
      try {
        const safeInclude = {
          client: true,
          contact: { include: { company: true } },
          company: true,
          manager: managerSelect,
          owner: managerSelect,
          stage: stageSelect,
          installments: { select: { id: true } },
          tasks: true
        };
        // SECURITY: zaxira so'rov ham AYNAN shu `where` bilan (egalik va
        // qidiruv shartlari — where.AND — saqlanadi). Ilgari AND o'chirilib,
        // oxirgi zaxira esa faqat tenantId bo'yicha so'rardi — operator
        // xato keltirib chiqarib, kompaniyaning barcha sdelkalarini olardi.
        deals = await prisma.deal.findMany({
          where,
          include: safeInclude,
          orderBy: { createdAt: 'desc' },
          take: 5000
        });
      } catch (finalErr) {
        console.error('[Prisma Deals Base Fallback]:', finalErr.message);
        throw finalErr;
      }
    }

    // Map contact to client for backwards compatibility
    // Har sdelka o'z valyutasida qaytadi; bosqich/umumiy yig'indilar uchun
    // asosiy valyutadagi qiymat (o'z sanasidagi Markaziy bank kursi bilan).
    const fx = currency.enabled() ? await currency.context(req.user.tenantId) : null;
    const mappedDeals = (deals || []).map(d => {
      if (fx) {
        d.amountRep = fx.convert(d.amount, d.currency, d.createdAt);
        d.paidRep = fx.convert(d.paidAmount, d.currency, d.createdAt);
      }
      if (!d.client && d.contact) {
        d.client = {
          id: d.contact.id,
          name: `${d.contact.firstName} ${d.contact.lastName || ''}`.trim(),
          phone: d.contact.phone,
          city: d.contact.city,
          email: d.contact.email,
          company: d.contact.company ? d.contact.company.name : null,
          companyAddress: d.contact.company ? d.contact.company.address : null,
          companyPhone: d.contact.company ? d.contact.company.phone : null,
          companyWebsite: d.contact.company ? d.contact.company.website : null
        };
      }
      return d;
    });

    // Sahifalangan so'rovda umumiy soni sarlavhada (javob shakli — massiv —
    // mavjud mijoz kodi uchun o'zgarmaydi).
    if (pageNum > 0) {
      res.set('X-Total-Count', String(totalCount));
      res.set('X-Page', String(pageNum));
      res.set('X-Limit', String(limitNum));
    }
    res.json(mappedDeals);
  } catch (error) {
    // Haqiqiy xato — 5xx (ilgari 200 + [] : baza o'chsa "sdelka yo'q" ko'rinardi)
    next(error);
  }
})

// Get deal details
router.get('/:id', async (req, res, next) => {
  try {
    const deal = await prisma.deal.findFirst({
      where: { id: Number(req.params.id), tenantId: req.user.tenantId },
      include: {
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true, address: true, companyPhone: true, companyEmail: true, companyWebsite: true, companyAddress: true, email: true } },
        contact: { include: { company: true } },
        company: true,
        manager: managerSelect,
        owner: managerSelect,
        stage: stageSelect,
        tasks: true,
        // Nasiya rejasi kartochkada ko'rsatiladi — ilgari bu yerda
        // qaytarilmasdi, shuning uchun jadval bazada bo'lsa ham kartochka
        // qayta ochilganda BO'SH ko'rinardi.
        installments: { orderBy: { dueDate: 'asc' } },
        stageHistory: {
          include: {
            fromStage: { select: { id: true, name: true } },
            toStage: { select: { id: true, name: true } },
            changedBy: { select: { id: true, fullName: true, email: true } }
          },
          orderBy: { changedAt: 'desc' }
        },
        activities: {
          include: { user: managerSelect },
          orderBy: { createdAt: 'desc' },
          take: 20
        },
        callLogs: {
          select: {
            id: true, type: true, duration: true, status: true, recordingUrl: true,
            startedAt: true, transcript: true, aiSummary: true, aiSentiment: true, aiAnalyzedAt: true,
            aiScore: true, aiCustomerSummary: true, aiOperatorSummary: true, aiRecommendations: true
          },
          orderBy: { startedAt: 'desc' }
        }
      }
    })
    if (!deal) return res.status(404).json({ message: 'Sdelka topilmadi' })

    if (!canAccessDeal(deal, req.userId, req.user?.role, req.user)) {
      // 404 — boshqa marshrutlar bilan bir xil (403 sdelka mavjudligini oshkor qilardi)
      return res.status(404).json({ message: 'Sdelka topilmadi' })
    }

    // Map contact to client for compatibility
    if (!deal.client && deal.contact) {
      deal.client = {
        id: deal.contact.id,
        name: `${deal.contact.firstName} ${deal.contact.lastName || ''}`.trim(),
        phone: deal.contact.phone,
        city: deal.contact.city,
        email: deal.contact.email,
        company: deal.contact.company ? deal.contact.company.name : null,
        companyAddress: deal.contact.company ? deal.contact.company.address : null,
        companyPhone: deal.contact.company ? deal.contact.company.phone : null,
        companyWebsite: deal.contact.company ? deal.contact.company.website : null
      };
    }

    if (!deal.activities) deal.activities = []
    res.json(deal)
  } catch (error) { next(error) }
})

// Create deal.
// Supports two input shapes:
//  1) classic — clientId pointing at an existing Client
//  2) "Быстрое добавление" quick-add — inline contact/company fields
//     (contactName, contactPhone, contactEmail, companyName, companyAddress).
//     When clientId is absent but any of those are provided, a new Client
//     row is auto-created first and the deal is linked to it.
/**
 * Pul maydonlarini tekshirish.
 *
 * Ilgari summa umuman tekshirilmasdi: API'ga manfiy `amount` yuborilsa
 * sdelka shunday saqlanar, keyin u "Zakazlar" yig'indisini KAMAYTIRIB,
 * butun moliyaviy hisobotni buzardi. Bosqich raqami noto'g'ri bo'lsa esa
 * baza chegara xatosi 500 bo'lib qaytardi — sabab tushunarsiz edi.
 *
 * @returns {string|null} xato matni yoki null
 */
function raqamniTekshir(body) {
  const maydonlar = [
    ['amount', 'Sdelka summasi'],
    ['paidAmount', "To'langan summa"],
    ['costPrice', 'Tan narx'],
    ['deliveryPrice', 'Yetkazish narxi']
  ];
  for (const [kalit, nom] of maydonlar) {
    const v = body[kalit];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isNaN(n)) return nom + " raqam bo'lishi kerak";
    if (n < 0) return nom + " manfiy bo'lishi mumkin emas";
  }
  return null;
}

router.post('/', requirePermission('deals.create'), async (req, res, next) => {
  try {
    const valError = await validateMandatoryFields(req, req.body, false);
    if (valError) return res.status(400).json({ message: valError });
    // Qo'lda kiritilgan maydonlarni tozalab, majburiylarini tekshiramiz
    const qold = await qoldaMaydonlar(req, req.body.customFields);
    if (qold.xato) return res.status(400).json({ message: qold.xato });

    const raqamXato = raqamniTekshir(req.body);
    if (raqamXato) return res.status(400).json({ message: raqamXato });

    // Bosqich ko'rsatilgan bo'lsa, u shu korxonaga tegishli ekanini
    // OLDINDAN tekshiramiz — aks holda baza chegara xatosi 500 bo'lib,
    // foydalanuvchiga sababi ko'rinmasdi.
    if (req.body.stageId !== undefined && req.body.stageId !== null && req.body.stageId !== '') {
      const st = await prisma.pipelineStage.findFirst({
        where: { id: Number(req.body.stageId), tenantId: req.user.tenantId },
        select: { id: true }
      });
      if (!st) return res.status(400).json({ message: "Bunday bosqich topilmadi" });
    }

    const {
      productName, amount, paidAmount, status, notes, clientId, contactId, companyId, deadline, stageId, pipelineId,
      contactName, contactPhone, contactPhone2, contactEmail, companyName, companyAddress, city, address, costPrice, quantity, createdAt, warehouse,
      productColor, driverPhone, tags, ownerId, managerId, currency, probability, expectedCloseDate, source, customFields
    } = req.body
    if (!productName || typeof productName !== 'string' || !productName.trim()) return res.status(400).json({ message: 'Mahsulot nomi majburiy' })
    if (productName.length > 300) return res.status(400).json({ message: 'Mahsulot nomi 300 belgidan oshmasin' })

    // Mas'ul xodim — PATCH bilan bir xil qoida: admin/manager istalgan faol
    // xodimga, operator faqat o'ziga; mavjud bo'lmagan ID → 400 (ilgari 500).
    {
      const isSupervisor = req.user?.role === 'admin' || req.user?.role === 'manager';
      for (const [field, val] of [['managerId', managerId], ['ownerId', ownerId]]) {
        if (val === undefined || val === null || val === '') continue;
        const next = Number(val);
        if (!Number.isInteger(next) || next <= 0) return res.status(400).json({ message: `${field} noto'g'ri` });
        if (!isSupervisor && next !== req.userId) return res.status(403).json({ message: "Sdelkani boshqa xodimga biriktirishga ruxsatingiz yo'q" });
        const u = await prisma.user.findFirst({ where: { id: next, tenantId: req.user.tenantId, isActive: true }, select: { id: true } });
        if (!u) return res.status(400).json({ message: "Mas'ul xodim topilmadi" });
      }
    }

    const effectiveSource = (source && String(source).trim() !== '' && source !== 'null' && source !== 'undefined')
      ? String(source).trim().slice(0, 50)
      : 'oddiy';

    // CORRECTNESS: sdelka yaratilganda tan narx (costPrice) ko'rsatilmasa,
    // Mahsulotlar katalogidagi shu nomdagi mahsulotning tan narxidan
    // avtomatik olinadi. Buning o'rniga admin "Tahlil → Tan narx" bo'limida
    // har bir sdelkani qo'lda "biriktirishi" shart bo'lardi — yangi sotuv
    // shu qadam bajarilmaguncha "Tan narx"/"Sof foyda" hisobiga kirmasdi.
    // Miqdor (dona): maydondan, bo'lmasa nomdagi "2ta"/"3 dona"dan (F-10).
    // Tan narx = katalogdagi BIR DONA narxi × miqdor.
    const resolvedQuantity = togriMiqdor(quantity) || parseProduct(productName).qty || 1;
    let resolvedCostPrice = costPrice !== undefined && costPrice !== null && costPrice !== '' ? Number(costPrice) : null;
    if ((resolvedCostPrice === null || resolvedCostPrice === 0) && productName) {
      const catalogMatch = await prisma.productCatalog.findFirst({
        where: { tenantId: req.user.tenantId, name: { equals: parseProduct(productName).name, mode: 'insensitive' } }
      });
      if (!catalogMatch && productName.trim() !== parseProduct(productName).name) {
        const exact = await prisma.productCatalog.findFirst({ where: { tenantId: req.user.tenantId, name: { equals: productName.trim(), mode: 'insensitive' } } });
        if (exact) resolvedCostPrice = (exact.price || 0) * resolvedQuantity;
      } else if (catalogMatch) resolvedCostPrice = (catalogMatch.price || 0) * resolvedQuantity;
    }

    let resolvedClientId = clientId ? Number(clientId) : null
    let resolvedContactId = contactId ? Number(contactId) : null
    let resolvedCompanyId = companyId ? Number(companyId) : null

    // Verify contactId existence to prevent PostgreSQL foreign key constraint violation
    if (resolvedContactId) {
      const cExists = await prisma.contact.findFirst({ where: { id: resolvedContactId, tenantId: req.user.tenantId } });
      if (!cExists) resolvedContactId = null;
    }
    // Verify clientId existence
    if (resolvedClientId) {
      const clExists = await prisma.client.findFirst({ where: { id: resolvedClientId, tenantId: req.user.tenantId } });
      if (!clExists) resolvedClientId = null;
    }

    if (!resolvedContactId && !resolvedClientId) {
      const hasQuickAddFields = [contactName, contactPhone, contactPhone2, contactEmail, companyName, companyAddress, city, req.body.companyPhone, req.body.companyEmail, req.body.companyWebsite]
        .some(v => v !== undefined && v !== null && String(v).trim() !== '')

      if (hasQuickAddFields) {
        // Kompaniya alohida yozuv sifatida yaratilmaydi (B2B "Kompaniya" bo'limi olib tashlangan) —
        // nomi mijozning o'z `company` maydonida saqlanadi (quyida, mijoz yaratish/yangilashda).

        const cName = contactName ? contactName.trim() : "Noma'lum Mijoz";
        const cleanPhone = normalizePhone(contactPhone);
        const cleanPhone2 = normalizePhone(contactPhone2 || req.body.phone2);

        // 1. Find or create Client
        let client = null;
        const clientSearchOr = [
          ...getPhoneSearchFilter(cleanPhone),
          ...getPhoneSearchFilter(cleanPhone2)
        ];

        if (clientSearchOr.length > 0) {
          client = await prisma.client.findFirst({
            where: { AND: [{ tenantId: req.user.tenantId }, { OR: clientSearchOr }] }
          });
        }

        if (client) {
          const updateData = {};
          if (cName && cName !== "Noma'lum Mijoz" && (!client.name || client.name === "Noma'lum Mijoz")) updateData.name = cName;
          if (city && !client.city) updateData.city = city;
          if (contactEmail && !client.email) updateData.email = contactEmail;
          if (cleanPhone2 && !client.phone2 && client.phone !== cleanPhone2) updateData.phone2 = cleanPhone2;
          if (cleanPhone && !client.phone && client.phone2 !== cleanPhone) updateData.phone = cleanPhone;

          if (Object.keys(updateData).length > 0) {
            client = await prisma.client.update({
              where: { id: client.id },
              data: updateData
            });
          }
        } else {
          client = await prisma.client.create({
            data: {
              name: cName,
              phone: cleanPhone || null,
              phone2: cleanPhone2 || null,
              email: contactEmail || null,
              city: city || null,
              address: address !== undefined ? (address || null) : undefined,
              notes: "Qo'lda kiritilgan / Sdelka modal",
              ownerId: req.userId,
              tenantId: req.user.tenantId
            }
          });
        }
        resolvedClientId = client.id;

        // "Kontakt" — Mijozning dublikati edi (ism bo'lingan, telefonlar takror); endi yaratilmaydi.
        // Ilgari `address` maydoni Contact modelida yo'q edi — har yangi mijozli sdelka 500 berardi.
      }
    } else if (resolvedContactId) {
      // If contactId is provided, ensure resolvedClientId matches that contact's client or find/create a Client with same phone
      const contactObj = await prisma.contact.findFirst({
        where: { id: resolvedContactId, tenantId: req.user.tenantId }
      });
      if (contactObj) {
        let client = null;
        if (contactObj.phone) {
          client = await prisma.client.findFirst({
            where: { phone: { contains: contactObj.phone }, tenantId: req.user.tenantId }
          });
        }
        if (!client) {
          const fullName = [contactObj.firstName, contactObj.lastName].filter(Boolean).join(' ') || "Noma'lum Mijoz";
          client = await prisma.client.create({
            data: {
              name: fullName,
              phone: contactObj.phone || null,
              email: contactObj.email || null,
              city: contactObj.city || null,
              notes: "Avtomatik bog'langan kontakt",
              ownerId: req.userId,
              tenantId: req.user.tenantId
            }
          });
        }
        resolvedClientId = client.id;
      }
    } else if (resolvedClientId && (contactPhone || city)) {
      // Mijoz allaqachon mavjud (masalan Instagram/Telegram chatidan sdelka
      // yaratilmoqda) — operator chat panelida to'ldirgan telefon/shahar
      // shu mijozning bo'sh maydonlariga yozib qo'yiladi. Mavjud qiymatni
      // ustidan yozib yubormaslik uchun faqat bo'sh bo'lgan maydonlar to'ldiriladi.
      const existingClient = await prisma.client.findFirst({ where: { id: resolvedClientId, tenantId: req.user.tenantId } });
      if (existingClient) {
        const clientUpdate = {};
        const cleanPhoneForUpdate = normalizePhone(contactPhone);
        if (cleanPhoneForUpdate && !existingClient.phone) clientUpdate.phone = cleanPhoneForUpdate;
        if (city && !existingClient.city) clientUpdate.city = city;
        if (Object.keys(clientUpdate).length > 0) {
          await prisma.client.update({ where: { id: resolvedClientId }, data: clientUpdate });
        }
      }
    }

    let resolvedPipelineId = pipelineId ? Number(pipelineId) : null
    let resolvedStageId = stageId ? Number(stageId) : null

    // Resolve pipelineId from stageId if stageId is provided but pipelineId is missing
    if (!resolvedPipelineId && resolvedStageId) {
      const stage = await prisma.pipelineStage.findFirst({
        where: { id: resolvedStageId, tenantId: req.user.tenantId }
      })
      if (stage && stage.pipelineId) {
        resolvedPipelineId = stage.pipelineId
      }
    }

    // Resolve default pipelineId if pipelineId is still missing
    if (!resolvedPipelineId) {
      const defaultPipeline = await prisma.pipeline.findFirst({
        where: { isDefault: true, tenantId: req.user.tenantId }
      })
      if (defaultPipeline) {
        resolvedPipelineId = defaultPipeline.id
      } else {
        const firstPipeline = await prisma.pipeline.findFirst({ where: { tenantId: req.user.tenantId } })
        if (firstPipeline) {
          resolvedPipelineId = firstPipeline.id
        }
      }
    }

    // Resolve stageId if missing
    if (resolvedPipelineId && !resolvedStageId) {
      const firstStage = await prisma.pipelineStage.findFirst({
        where: { pipelineId: resolvedPipelineId, tenantId: req.user.tenantId },
        orderBy: { order: 'asc' }
      })
      if (firstStage) {
        resolvedStageId = firstStage.id
      }
    }

    // Sdelka to'g'ridan-to'g'ri "sotildi" bosqichida yaratilsa (kamdan-kam
    // holat), ombor zaxirasi tekshiriladi — yetarli bo'lmasa sdelka umuman
    // yaratilmaydi (ombor hisobi hech qachon manfiyga tushmasin).

    // SDK/CORRECTNESS: `productColor` schema'da NOT NULL (`String @default("oddiy")`),
    // lekin bu yerda mahsulot rangi berilmasa `null` yuborilardi. Prisma buni
    // rad etardi — va shu rad javobidan keyingi auto-heal wrapper (config/
    // database.js) chalkash "Unknown argument tenantId/stage/pipeline..."
    // xabarlarini berib, HAQIQIY sababni butunlay yashirar edi: SDELKA HECH
    // QACHON YARATILMASDI. `undefined` — maydon berilmasa schema'dagi
    // "oddiy" defaultini qo'llaydi.
    // Holat (won/lost/new) va closedAt — bosqich bayroqlaridan (yagona qoida:
    // src/services/dealStage.js). Ilgari `status` so'rovdan olinar, closedAt
    // esa yutilgan bosqichda yaratilganda ham qo'yilmasdi.
    const stageForCreate = resolvedStageId
      ? await prisma.pipelineStage.findFirst({ where: { id: resolvedStageId, tenantId: req.user.tenantId } })
      : null;
    const createStatus = stageForCreate ? dealStage.statusForStage(stageForCreate) : 'new';
    const createUserName = req.user?.fullName || req.session?.user?.fullName || null;

    // Yaratish, tarix, jurnal va ombor — BITTA tranzaksiyada: zaxira yetmasa
    // sdelka umuman yaratilmaydi (ilgari yaratilib, ombor xatosi logga ketardi).
    let deal;
    try {
      deal = await prisma.$transaction(async (tx) => {
        // SDK/CORRECTNESS: `productColor` schema'da NOT NULL (`String @default("oddiy")`) —
        // `undefined` berilsa schema'dagi "oddiy" defaulti qo'llanadi.
        const createdDeal = await tx.deal.create({
          data: {
            tenant: { connect: { id: req.user.tenantId } },
            productName,
            title: productName,
            amount: amount ? Number(amount) : 0,
            paidAmount: paidAmount ? Number(paidAmount) : 0,
            costPrice: resolvedCostPrice || 0,
            quantity: resolvedQuantity,
            currency: await resolveDealCurrency(req.user.tenantId, currency),
            status: createStatus,
            closedAt: createStatus === 'new' ? null : new Date(),
            notes: notes || null,
            customFields: qold.qiymat,
            deadline: (deadline && !isNaN(new Date(deadline))) ? new Date(deadline) : null,
            createdAt: (createdAt && !isNaN(new Date(createdAt))) ? new Date(createdAt) : new Date(),
            client: resolvedClientId ? { connect: { id: resolvedClientId } } : undefined,
            contact: resolvedContactId ? { connect: { id: resolvedContactId } } : undefined,
            company: resolvedCompanyId ? { connect: { id: resolvedCompanyId } } : undefined,
            // UI'dagi "Mas'ul menejer" tanlovi hurmat qilinadi (berilmasa — yaratuvchi)
            manager: { connect: { id: managerId ? Number(managerId) : req.userId } },
            owner: { connect: { id: ownerId ? Number(ownerId) : (managerId ? Number(managerId) : req.userId) } },
            stage: resolvedStageId ? { connect: { id: resolvedStageId } } : undefined,
            pipeline: resolvedPipelineId ? { connect: { id: resolvedPipelineId } } : undefined,
            warehouse: warehouse || null,
            // Tozalangan manba (ilgari xom req.body.source — 'null'/'undefined' satrlari saqlanardi)
            source: effectiveSource,
            productColor: (productColor && productColor.trim()) ? productColor.trim() : undefined,
            driverPhone: driverPhone || null,
            tags: tags || '',
            probability: probability ? Number(probability) : 0,
            expectedCloseDate: expectedCloseDate ? new Date(expectedCloseDate) : null,
            stageUpdatedAt: new Date()
          }
        })

        // Boshlang'ich bosqich tarixi (voronkasida bosqich bo'lmagan korxonada
        // sdelka bosqichsiz yaratiladi va tarix yozilmaydi).
        if (resolvedStageId) {
          await tx.dealStageHistory.create({
            data: { tenantId: req.user.tenantId, dealId: createdDeal.id, fromStageId: null, toStageId: resolvedStageId, changedById: req.userId, changedAt: new Date() }
          });
        }
        await tx.activityLog.create({
          data: { tenantId: req.user.tenantId, dealId: createdDeal.id, userId: req.userId, action: 'Sdelka yaratildi', details: `"${productName}" sdelkasi yaratildi` }
        });

        // Ombor: bosqich "sotuv" bo'lsa 1 dona yechiladi (atomik; yetmasa StockError → rollback)
        await dealStage.syncStockForDeal(tx, createdDeal.id, {
          tenantId: req.user.tenantId, userName: createUserName, note: 'Sdelka #' + createdDeal.id + ' — sotuv (yaratilganda)'
        });

        const full = await tx.deal.findUnique({
          where: { id: createdDeal.id },
          include: {
            client: clientSelectFull,
            contact: { include: { company: true } },
            company: true,
            manager: managerSelect,
            owner: managerSelect,
            stage: stageSelect
          }
        })

        // Avtomatika: "qayta aloqa" / "ko'tarmadi" turidagi bosqichda yaratilsa — vazifa
        if (full.stage && dealStage.isCallbackStage(full.stage)) {
          const noAnswer = stageKinds.kindOf(full.stage) === 'no_answer';
          await tx.task.create({
            data: {
              tenantId: req.user.tenantId,
              title: (full.productName || 'Sdelka') + " bo'yicha vazifa",
              description: noAnswer
                ? (full.notes ? `${full.notes}\n[Tizim] Telefon ko'tarmadi. Qayta aloqaga chiqish.` : "Telefon ko'tarmadi. Qayta aloqaga chiqish.")
                : (full.notes || 'Avtomatik yaratilgan vazifa: mijoz bilan kelishilgan ishlarni bajarish'),
              dueDate: full.deadline ? new Date(full.deadline) : new Date(),
              dueTime: getCallbackDueTime(req.body.dueTime, full.deadline),
              actionType: 'Qayta aloqa',
              dealId: full.id,
              clientId: full.clientId,
              assignedToId: full.managerId || req.userId
            }
          });
        }

        full.tasks = await tx.task.findMany({
          where: { dealId: full.id, tenantId: req.user.tenantId },
          select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true }
        });
        return full;
      });
    } catch (e) {
      if (e instanceof StockError || e instanceof StageError) return res.status(e.status || 400).json({ message: e.message });
      throw e;
    }

    // Map contact to client for compat
    if (!deal.client && deal.contact) {
      deal.client = {
        id: deal.contact.id,
        name: `${deal.contact.firstName} ${deal.contact.lastName || ''}`.trim(),
        phone: deal.contact.phone,
        phone2: deal.contact.phone2,
        city: deal.contact.city,
        email: deal.contact.email,
        company: deal.contact.company ? deal.contact.company.name : null,
        companyAddress: deal.contact.company ? deal.contact.company.address : null,
        companyPhone: deal.contact.company ? deal.contact.company.phone : null,
        companyWebsite: deal.contact.company ? deal.contact.company.website : null
      };
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) broadcast({ type: 'deal_created', dealId: deal.id, deal, tenantId: req.user.tenantId });

    res.status(201).json(deal)
  } catch (error) { next(error) }
})

// Claim a deal
router.post('/:id/claim', requireRole('admin', 'manager', 'operator'), async (req, res, next) => {
  try {
    const dealId = Number(req.params.id)
    const updated = await prisma.$transaction(async (tx) => {
      // Atomic, race-safe claim: the WHERE clause itself enforces
      // "still unclaimed" — only one concurrent request can ever match
      // managerId: null, so a deal can never be claimed by someone else,
      // race or no race. (Previously an OR-branch also allowed re-claiming
      // any deal sitting in a "Yangi" stage regardless of current
      // managerId, defeating the point of claiming entirely.)
      const result = await tx.deal.updateMany({
        where: { id: dealId, tenantId: req.user.tenantId, managerId: null },
        data: { managerId: req.userId }
      })

      if (result.count === 0) {
        const existing = await tx.deal.findFirst({ where: { id: dealId, tenantId: req.user.tenantId } })
        if (!existing) throw new Error('NOT_FOUND')
        throw new Error('ALREADY_CLAIMED')
      }

      const deal = await tx.deal.findFirst({ where: { id: dealId, tenantId: req.user.tenantId } })
      await tx.activityLog.create({
        data: {
          tenantId: req.user.tenantId,
          action: 'Sdelka o\'zlashtirildi',
          details: `Sdelka menejerga biriktirildi`,
          dealId: deal.id,
          userId: req.userId
        }
      })
      return deal
    })

    return res.json(updated)
  } catch (error) {
    if (error.message === 'NOT_FOUND') return res.status(404).json({ message: 'Sdelka topilmadi' })
    if (error.message === 'ALREADY_CLAIMED') return res.status(400).json({ message: 'Bu sdelka allaqachon boshqa menejerga tegishli' })
    next(error)
  }
})

// Bulk update deal stage and/or status
router.patch('/bulk/stage', requirePermission('deals.change_stage'), async (req, res, next) => {
  try {
    const { ids, stageId } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: "Sdelkalar ro'yxati noto'g'ri" });
    }

    const numericIds = [...new Set(ids.map(Number).filter(id => Number.isInteger(id) && id > 0))];
    if (numericIds.length === 0) {
      return res.status(400).json({ message: "Sdelkalar ID ro'yxati bo'sh" });
    }
    if (numericIds.length > 500) {
      return res.status(400).json({ message: "Bir martada 500 tagacha sdelka ko'chirish mumkin" });
    }

    // Holat (won/lost/new) bosqichdan kelib chiqadi — alohida "status" qabul
    // qilinmaydi (ilgari bosqich NOMIDAN 'yutil'/'rad' qidirilardi).
    const targetStageId = Number(stageId);
    if (!Number.isInteger(targetStageId) || targetStageId <= 0) {
      return res.status(400).json({ message: 'Bosqich tanlanmagan' });
    }
    const targetStage = await prisma.pipelineStage.findFirst({ where: { id: targetStageId, tenantId: req.user.tenantId } });
    if (!targetStage) return res.status(400).json({ message: 'Bosqich topilmadi' });

    // "Ko'tarmadi"ga ommaviy o'tkazish — keyingi qo'ng'iroq hammasiga bitta (majburiy)
    let bulkNextCall = null;
    if (dealSignals.enabled() && dealSignals.isNoAnswer(targetStage)) {
      try { bulkNextCall = dealSignals.parseNextCall(req.body.nextCall); } catch (e) { return sendSignalError(res, e); }
    }

    const dealsToUpdate = await prisma.deal.findMany({
      where: { id: { in: numericIds }, tenantId: req.user.tenantId },
      include: { stage: stageSelect }
    });
    const allowedDeals = req.user?.role === 'admin'
      ? dealsToUpdate
      : dealsToUpdate.filter(d => d.managerId === null || d.managerId === req.userId);
    if (allowedDeals.length === 0) {
      return res.status(403).json({ message: "Tanlangan sdelkalarni o'zgartirish ruxsati sizda yo'q" });
    }

    // Har sdelka O'Z tranzaksiyasida: bittasida zaxira yetmasa yoki qoida
    // buzilsa, u o'tkazib yuboriladi (sabab bilan), qolganlari ko'chadi.
    // Ilgari hammasi bitta tranzaksiyada, ombor xatosi esa yutilardi.
    const userName = req.user?.fullName || req.session?.user?.fullName || null;
    const finalDeals = [];
    const skipped = [];
    const bulkSignals = [];
    for (const deal of allowedDeals) {
      if (deal.stageId === targetStage.id) { skipped.push({ id: deal.id, reason: 'allaqachon shu bosqichda' }); continue; }
      try {
        const r = await prisma.$transaction(async (tx) => dealStage.applyStageTransition(tx, {
          tenantId: req.user.tenantId, dealId: deal.id, fromStage: deal.stage, toStage: targetStage,
          userId: req.userId, userName, source: 'bulk', nextCall: bulkNextCall,
          taskDueTime: getCallbackDueTime(req.body.dueTime, deal.deadline),
          include: { client: clientSelectShort, manager: managerSelect, stage: stageSelect }
        }));
        finalDeals.push(r.deal);
        bulkSignals.push({ dealId: deal.id, sig: r.signal });
      } catch (e) {
        if (e instanceof StockError || e instanceof StageError) { skipped.push({ id: deal.id, reason: e.message }); continue; }
        throw e;
      }
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      for (const d of finalDeals) broadcast({ type: 'deal_updated', dealId: d.id, deal: d, tenantId: req.user.tenantId });
    }
    for (const b of bulkSignals) dealSignals.afterCommit({ tenantId: req.user.tenantId, dealId: b.dealId, result: b.sig }).catch(() => {});

    const notAllowed = numericIds.length - allowedDeals.length;
    const skippedCount = skipped.length + notAllowed;
    res.json({
      message: `${finalDeals.length} ta sdelka muvaffaqiyatli ko'chirildi.` + (skippedCount ? ` ${skippedCount} tasi o'tkazib yuborildi.` : ''),
      updatedCount: finalDeals.length,
      skippedCount,
      skipped
    });
  } catch (error) {
    next(error);
  }
});

// Update deal
router.patch('/:id', requirePermission('deals.edit'), async (req, res, next) => {
  try {
    // Bu marshrut orqali BOSQICHNI ham o'zgartirish mumkin, shuning uchun
    // so'rovda stageId bo'lsa alohida "deals.change_stage" ruxsati talab
    // qilinadi. Aks holda faqat "tahrirlash" huquqi berilgan xodim
    // sdelkani "Yutilgan"ga surib, hisobotlarni o'zgartira olardi.
    if (req.body && req.body.stageId !== undefined && req.body.stageId !== null) {
      const { hasPermission } = require('../middleware/auth');
      if (!hasPermission(req.user || req.session?.user, 'deals.change_stage')) {
        return res.status(403).json({ message: "Bosqichni o'zgartirishga ruxsatingiz yo'q", permission: 'deals.change_stage' });
      }
    }
    const data = {};
    const valError = await validateMandatoryFields(req, req.body, true);
    if (valError) return res.status(400).json({ message: valError });
    const raqamXato = raqamniTekshir(req.body);
    if (raqamXato) return res.status(400).json({ message: raqamXato });

    const {
      productName, amount, paidAmount, status, notes, clientId, deadline, managerId, stageId, costPrice, quantity, deliveryPrice,
      contactName, contactPhone, contactPhone2, city, address, contactEmail, createdAt, warehouse, productColor, driverPhone, tags, source,
      customFields
    } = req.body

    // Valyuta (so'm/$/€) — faqat 'multiCurrency' moduli bor tarifda.
    let currencyValue;
    if (req.body.currency !== undefined && currency.enabled()) {
      if (!currency.isSupported(req.body.currency)) {
        return res.status(400).json({ message: `Valyuta noto'g'ri. Tanlash mumkin: ${currency.SUPPORTED.join(', ')}` });
      }
      currencyValue = req.body.currency;
    }

    // Tarif (Selo 1/2/3, Individual) — faqat 'tariffs' moduli bor tarifda;
    // boshqa tariflarda maydon jimgina e'tiborsiz qoldiriladi.
    let tariffValue;
    if (req.body.tariff !== undefined && edition.hasModule('tariffs')) {
      const t = dealTariffs.parse(req.body.tariff);
      if (!t.ok) return res.status(400).json({ message: t.message });
      tariffValue = t.value;
    }

    const clientPhone2Val = contactPhone2 !== undefined ? contactPhone2 : req.body.phone2;

    if (source !== undefined && (!source || String(source).trim() === '' || source === 'null' || source === 'undefined')) {
      return res.status(400).json({ message: "Sdelka manbasi (source) to'ldirilishi majburiy!" });
    }

    const existing = await prisma.deal.findFirst({
      where: { id: Number(req.params.id), tenantId: req.user.tenantId },
      include: { stage: true }
    })
    if (!existing) return res.status(404).json({ message: 'Sdelka topilmadi' })

    if (!canAccessDeal(existing, req.userId, req.user?.role, req.user)) {
      return res.status(403).json({ message: "Boshqa menejer sdelkasini o'zgartira olmaysiz" })
    }

    // SECURITY: "sezgir" maydonlar — faqat qiymat HAQIQATAN o'zgarganda
    // tekshiriladi (drawer butun formani yuboradi, o'zgarmagan qiymat
    // tahrirni bloklamasin):
    //  • status → deals.change_stage (aks holda won/lost'ni qo'lda qo'yib,
    //    KPI va oylik hisobini sun'iy oshirish mumkin edi);
    //  • managerId/ownerId → admin/manager istalgan xodimga; operator faqat
    //    o'ziga; qiymat shu kompaniyaning faol xodimi bo'lishi shart;
    //  • createdAt → faqat admin (sana orqali hisobot davrini "ko'chirish");
    //  • clientId → shu kompaniya mijozi bo'lishi shart.
    {
      const role = req.user?.role;
      const isSupervisor = role === 'admin' || role === 'manager';
      if (status !== undefined && status !== existing.status) {
        if (!hasPermission(req.user, 'deals.change_stage')) {
          return res.status(403).json({ message: "Holatni o'zgartirishga ruxsatingiz yo'q", permission: 'deals.change_stage' });
        }
        if (typeof status !== 'string' || status.length > 30) return res.status(400).json({ message: "Holat noto'g'ri" });
      }
      for (const [field, val] of [['managerId', managerId], ['ownerId', req.body.ownerId]]) {
        if (val === undefined) continue;
        const next = val ? Number(val) : null;
        if (next === existing[field]) continue;
        if (!isSupervisor && next !== req.userId) {
          return res.status(403).json({ message: "Sdelkani boshqa xodimga o'tkazishga ruxsatingiz yo'q" });
        }
        if (next !== null) {
          const u = await prisma.user.findFirst({ where: { id: next, tenantId: req.user.tenantId, isActive: true }, select: { id: true } });
          if (!u) return res.status(400).json({ message: "Mas'ul xodim topilmadi" });
        }
      }
      // Formadagi datetime-local daqiqa aniqligida — shu aniqlikda solishtiramiz
      const minuteOf = (d) => Math.floor(new Date(d).getTime() / 60000);
      if (createdAt !== undefined && createdAt && existing.createdAt &&
          minuteOf(createdAt) !== minuteOf(existing.createdAt) && role !== 'admin') {
        return res.status(403).json({ message: "Yaratilgan sanani faqat administrator o'zgartiradi" });
      }
      if (clientId && Number(clientId) !== existing.clientId) {
        const c = await prisma.client.findFirst({ where: { id: Number(clientId), tenantId: req.user.tenantId }, select: { id: true } });
        if (!c) return res.status(400).json({ message: 'Mijoz topilmadi' });
      }
    }

    // 🔒 UNASSIGNED LEAD AUTO-CLAIM ON FIRST TOUCH:
    if (!existing.managerId && req.userId && req.user?.role !== 'admin') {
      data.managerId = req.userId;
      data.ownerId = existing.ownerId || req.userId;
    }

    const cleanContactPhone = normalizePhone(contactPhone);
    const cleanContactPhone2 = normalizePhone(clientPhone2Val);

    let resolvedClientId = clientId !== undefined ? (clientId ? Number(clientId) : null) : existing.clientId;

    if (!resolvedClientId) {
      const hasQuickAddFields = [contactName, cleanContactPhone, cleanContactPhone2, city, req.body.companyName, req.body.companyAddress, req.body.companyPhone, req.body.companyEmail, req.body.companyWebsite]
        .some(v => v !== undefined && v !== null && String(v).trim() !== '')

      if (hasQuickAddFields) {
        const clientSearchOr = [
          ...getPhoneSearchFilter(cleanContactPhone),
          ...getPhoneSearchFilter(cleanContactPhone2)
        ];
        let foundClient = null;
        if (clientSearchOr.length > 0) {
          foundClient = await prisma.client.findFirst({ where: { AND: [{ tenantId: req.user.tenantId }, { OR: clientSearchOr }] } });
        }

        if (foundClient) {
          resolvedClientId = foundClient.id;
        } else {
          const newClient = await prisma.client.create({
            data: {
              name: (contactName && contactName.trim()) || req.body.companyName || "Noma'lum mijoz",
              phone: cleanContactPhone || null,
              phone2: cleanContactPhone2 || null,
              city: city || null,
              address: address !== undefined ? (address || null) : undefined,
              company: req.body.companyName || null,
              companyAddress: req.body.companyAddress || null,
              companyPhone: req.body.companyPhone || null,
              companyEmail: req.body.companyEmail || null,
              companyWebsite: req.body.companyWebsite || null,
              ownerId: req.userId,
              tenantId: req.user.tenantId
            }
          });
          resolvedClientId = newClient.id;
        }
      }
    } else {
      // Update existing client
      const clientUpdateData = {};
      if (contactName !== undefined && contactName !== null) clientUpdateData.name = contactName.trim();
      if (contactPhone !== undefined && contactPhone !== null) clientUpdateData.phone = cleanContactPhone;
      if (clientPhone2Val !== undefined && clientPhone2Val !== null) clientUpdateData.phone2 = cleanContactPhone2;
      if (city !== undefined && city !== null) clientUpdateData.city = city.trim();
      if (req.body.companyPhone !== undefined) clientUpdateData.companyPhone = req.body.companyPhone;
      if (req.body.companyEmail !== undefined) clientUpdateData.companyEmail = req.body.companyEmail;
      if (req.body.companyWebsite !== undefined) clientUpdateData.companyWebsite = req.body.companyWebsite;
      if (req.body.companyName !== undefined) clientUpdateData.company = req.body.companyName;
      if (req.body.companyAddress !== undefined) clientUpdateData.companyAddress = req.body.companyAddress;
      if (req.body.contactEmail !== undefined) clientUpdateData.email = req.body.contactEmail;
      if (address !== undefined) clientUpdateData.address = address ? String(address).trim() : null;

      if (Object.keys(clientUpdateData).length > 0) {
        await prisma.client.update({
          where: { id: resolvedClientId },
          data: clientUpdateData
        });
      }

      // Sync with Contact table if contactId exists
      if (existing.contactId) {
        const contactUpdateData = {};
        if (contactName !== undefined && contactName !== null) {
          const nameParts = contactName.trim().split(/\s+/);
          contactUpdateData.firstName = nameParts[0] || "Nomsiz";
          contactUpdateData.lastName = nameParts.slice(1).join(' ') || null;
        }
        if (contactPhone !== undefined && contactPhone !== null) contactUpdateData.phone = cleanContactPhone;
        if (clientPhone2Val !== undefined && clientPhone2Val !== null) contactUpdateData.phone2 = cleanContactPhone2;
        if (city !== undefined && city !== null) contactUpdateData.city = city.trim();

        if (Object.keys(contactUpdateData).length > 0) {
          await prisma.contact.update({
            where: { id: existing.contactId },
            data: contactUpdateData
          });
        }
      }
    }

    if (productName !== undefined) data.productName = productName
    if (amount !== undefined) data.amount = Number(amount)
    // To'lovlar daftari (1-to'lov, 2-to'lov...) yuritilayotgan sdelkada
    // "To'langan" summa faqat daftardan hisoblanadi — tahrirlash oynasidagi
    // eski qiymat uni bosib yubormasin (aks holda to'lovlar yig'indisi va
    // "To'langan" bir-biridan farq qilib qolardi).
    if (paidAmount !== undefined && !(await dealPayments.hasLedger(req.user.tenantId, existing.id))) {
      data.paidAmount = Number(paidAmount)
    }
    // SECURITY: costPrice drives company-wide "Tan narx" / "Sof foyda"
    // reporting (admin-only KPIs) — this generic PATCH has no role gate
    // (operators can edit their own assigned deals here), so without this
    // check an operator could freely inflate or zero out their own deal's
    // reported cost, distorting company profit figures. Silently ignored
    // rather than erroring, so a legitimate save of other fields by an
    // operator doesn't fail just because their client also sent costPrice.
    if (quantity !== undefined) {
      const q = togriMiqdor(quantity)
      if (q === null) return res.status(400).json({ message: "Miqdor 1 dan 100000 gacha butun son bo'lishi kerak" })
      data.quantity = q
    }
    const yangiMiqdor = data.quantity || existing.quantity || 1
    if (costPrice !== undefined && (req.user?.role === 'admin' || req.user?.role === 'manager')) {
      data.costPrice = Number(costPrice) || 0
    } else if ((productName !== undefined && productName !== existing.productName && !existing.costPrice) ||
               (data.quantity !== undefined && data.quantity !== existing.quantity)) {
      // Mahsulot nomi yoki miqdor o'zgardi, costPrice qo'lda berilmadi —
      // katalogdagi bir dona narxi × miqdor (POST /deals bilan bir xil, F-10).
      // Nom o'zgarganda faqat eski costPrice 0 bo'lsa; miqdor o'zgarganda
      // esa faqat katalogda mos mahsulot bo'lsa (qo'lda kiritilgan tan narx
      // katalogsiz mahsulotda saqlanib qoladi).
      const nom = productName !== undefined ? productName : existing.productName
      const catalogMatch = nom ? await prisma.productCatalog.findFirst({
        where: { tenantId: req.user.tenantId, name: { equals: parseProduct(nom).name, mode: 'insensitive' } }
      }) : null
      if (catalogMatch) data.costPrice = (catalogMatch.price || 0) * yangiMiqdor
    }
    if (deliveryPrice !== undefined) data.deliveryPrice = Number(deliveryPrice) || 0
    // `status` qo'lda yozilmaydi — bosqichdan hisoblanadi (quyida, dealStage)
    if (notes !== undefined) data.notes = notes
    if (resolvedClientId !== undefined) data.clientId = resolvedClientId
    if (deadline !== undefined) data.deadline = (deadline && !isNaN(new Date(deadline))) ? new Date(deadline) : null
    // Yaratilgan sana faqat HAQIQIY qiymat kelganda o'zgaradi. Ilgari bo'sh/
    // null kelsa (tahrirlash oynasi doim yuboradi) sana jimgina BUGUNGA
    // ko'chib, sdelka boshqa hisobot davriga o'tib ketardi.
    if (createdAt !== undefined && createdAt && !isNaN(new Date(createdAt))) {
      data.createdAt = new Date(createdAt);
    }
    if (tags !== undefined) data.tags = tags;
    if (managerId !== undefined) {
      data.managerId = managerId ? Number(managerId) : null
    } else if (existing.managerId === null && req.userId) {
      // Unassigned deal auto-claimed by operator performing the action
      data.managerId = req.userId
    }
    // Bosqich SHU marshrut orqali ham o'zgaradi (kartochkadagi ro'yxat,
    // ommaviy tahrir, API). Ilgari tarix faqat /:id/stage marshrutida
    // yozilardi — natijada sdelka "Yutilgan"ga kim va qachon o'tkazgani
    // hech qayerda qolmasdi.
    // Bosqich SHU marshrut orqali ham o'zgaradi (kartochkadagi ro'yxat, API).
    // O'tishning o'zi — yagona servis (src/services/dealStage.js) orqali,
    // quyidagi tranzaksiyada: status/closedAt bosqichdan, tarix, ombor,
    // vazifalar, lid signallari. Bu yerda faqat tekshiruv.
    let stageChangeTo = null;
    let signalNextCall = null;
    if (stageId !== undefined && stageId !== null && stageId !== '') {
      const stageIdNum = Number(stageId);
      if (!Number.isInteger(stageIdNum) || stageIdNum <= 0) return res.status(400).json({ message: "Noto'g'ri bosqich ID" })
      const stage = await prisma.pipelineStage.findFirst({ where: { id: stageIdNum, tenantId: req.user.tenantId } })
      if (!stage) return res.status(400).json({ message: 'Bosqich topilmadi' })
      if (stage.id !== existing.stageId) {
        stageChangeTo = stage;
        if (dealSignals.needsNextCall(existing.stage, stage)) {
          try { signalNextCall = dealSignals.parseNextCall(req.body.nextCall); } catch (e) { return sendSignalError(res, e); }
        }
      }
    }
    // Holat (won/lost/new) bosqichdan hisoblanadi — qo'lda yuborilgan `status`
    // faqat bosqich bilan birga o'zgaradi. Aks holda "Yangi" bosqichida turgan
    // sdelka status='won' bo'lib KPI/oylikka kirib ketardi.
    if (status !== undefined && status !== existing.status && !stageChangeTo) {
      return res.status(400).json({ message: "Sdelka holati bosqichdan kelib chiqadi — holatni o'zgartirish uchun bosqichni o'zgartiring" })
    }
    if (warehouse !== undefined) data.warehouse = warehouse || null
    if (productColor !== undefined) data.productColor = (typeof productColor === 'string' && productColor.trim()) ? productColor.trim().slice(0, 60) : 'oddiy'
    if (driverPhone !== undefined) data.driverPhone = driverPhone || null
    if (source !== undefined) data.source = source || 'oddiy'
    if (tariffValue !== undefined && tariffValue !== existing.tariff) data.tariff = tariffValue
    if (currencyValue !== undefined && currencyValue !== existing.currency) {
      // To'lovlar sdelka valyutasida yozilgan: valyuta almashsa ular
      // ma'nosini yo'qotadi (5 000 000 so'm → 5 000 000 $). Shuning uchun
      // to'lovi bor sdelkada valyutani almashtirib bo'lmaydi.
      if (await dealPayments.hasLedger(req.user.tenantId, existing.id)) {
        return res.status(400).json({ message: "Bu sdelkada to'lovlar bor — valyutani o'zgartirish uchun avval to'lovlarni o'chiring" });
      }
      data.currency = currencyValue
    }
    if (customFields !== undefined) {
      const qold = await qoldaMaydonlar(req, customFields);
      if (qold.xato) return res.status(400).json({ message: qold.xato });
      data.customFields = qold.qiymat;
    }

    const patchInclude = { client: clientSelectFull, manager: managerSelect, stage: stageSelect };
    const userName = req.user?.fullName || req.session?.user?.fullName || null;
    let patchSignal = null;
    let deal;
    try {
      deal = await prisma.$transaction(async (tx) => {
        if (stageChangeTo) {
          const r = await dealStage.applyStageTransition(tx, {
            tenantId: req.user.tenantId, dealId: existing.id, fromStage: existing.stage, toStage: stageChangeTo,
            userId: req.userId, userName, source: 'edit', nextCall: signalNextCall, extraData: data,
            taskDueTime: getCallbackDueTime(req.body.dueTime, data.deadline !== undefined ? data.deadline : existing.deadline),
            include: patchInclude
          });
          patchSignal = r.signal;
          return r.deal;
        }
        const updated = await tx.deal.update({ where: { id: existing.id }, data, include: patchInclude });
        // Summa yoki to'langan o'zgardi — nasiya oylari qoplanishi qayta hisoblanadi
        if (data.paidAmount !== undefined || data.amount !== undefined) {
          await require('../services/nasiyaSchedule').rebalance(tx, req.user.tenantId, existing.id);
        }
        // Bosqich o'zgarmagan, lekin ombor/mahsulot/rang o'zgargan bo'lishi
        // mumkin — ombor holatini joriy bosqichga moslaymiz (tranzaksiyada).
        if (warehouse !== undefined || productColor !== undefined || productName !== undefined) {
          const st = await dealStage.syncStockForDeal(tx, existing.id, { tenantId: req.user.tenantId, userName, note: 'Sdelka #' + existing.id + ' — tahrir' });
          updated.stockDecremented = st.stockDecremented;
        }
        return updated;
      });
    } catch (e) {
      if (e instanceof StockError || e instanceof StageError) {
        return res.status(e.status || 400).json({ message: e.message, ...(e.requiresTransportExpense ? { requiresTransportExpense: true, dealId: e.dealId } : {}) });
      }
      throw e;
    }

    if (stageChangeTo) {
      await withSignalFields(prisma, deal);
      dealSignals.afterCommit({ tenantId: req.user.tenantId, dealId: existing.id, result: patchSignal }).catch(() => {});
    }

    // Attach tasks so response has full tasks array
    deal.tasks = await prisma.task.findMany({
      where: { dealId: deal.id, tenantId: req.user.tenantId },
      select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true }
    });

    // Bosqich o'zgarishi jurnalini servis yozadi; qolgan tahrirlar shu yerda.
    const ozgarganMaydonlar = Object.keys(data).filter(k => !['stageId', 'stageUpdatedAt'].includes(k));
    if (!stageChangeTo && ozgarganMaydonlar.length > 0) {
      await logActivity(deal.id, req.userId, 'Sdelka yangilandi', ozgarganMaydonlar.join(', ') + " o'zgartirildi", req.user.tenantId)
    }
    if (data.currency !== undefined) {
      await logActivity(deal.id, req.userId, 'Valyuta o\'zgartirildi', `Valyuta: ${existing.currency || 'UZS'} → ${data.currency}`, req.user.tenantId)
    }
    // Tarif o'zgarishi alohida, tushunarli qatorda: "Tarif: Selo 1 → Selo 2"
    if (data.tariff !== undefined) {
      await logActivity(deal.id, req.userId, 'Tarif tanlandi',
        `Tarif: ${dealTariffs.labelOf(existing.tariff) || 'tanlanmagan'} → ${dealTariffs.labelOf(data.tariff) || 'olib tashlandi'}`, req.user.tenantId)
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) broadcast({ type: 'deal_updated', dealId: deal.id, deal, tenantId: req.user.tenantId });

    res.json(deal)
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Sdelka topilmadi' })
    next(error)
  }
})

// Move deal to another stage (dedicated endpoint for Kanban drag-and-drop).
// Strict validation + atomic transaction: if the activity-log write fails,
// the stage change is rolled back automatically by Prisma's $transaction —
// the deal never ends up "half moved".
router.patch('/:id/stage', requirePermission('deals.change_stage'), async (req, res, next) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "Noto'g'ri sdelka ID" })
    }

    const { stageId, reason, dueDate, dueTime } = req.body
    let newStageId = null
    if (stageId !== null && stageId !== undefined && stageId !== '') {
      newStageId = Number(stageId)
      if (!Number.isInteger(newStageId) || newStageId <= 0) {
        return res.status(400).json({ message: "Noto'g'ri bosqich ID" })
      }
    }

    const existing = await prisma.deal.findFirst({
      where: { id, tenantId: req.user.tenantId },
      include: { stage: stageSelect }
    })
    if (!existing) return res.status(404).json({ message: 'Sdelka topilmadi' })

    // Dastlabki tekshiruv (bu qism tranzaksiyadan tashqarida, tezkor xatolik berish uchun)
    if (!canAccessDeal(existing, req.userId, req.user?.role, req.user)) {
      return res.status(403).json({ message: "Boshqa menejer sdelkasini o'zgartira olmaysiz" })
    }

    let newStage = null;
    if (newStageId !== null) {
      newStage = await prisma.pipelineStage.findFirst({ where: { id: newStageId, tenantId: req.user.tenantId } });
      if (!newStage) return res.status(400).json({ message: 'Bosqich topilmadi' });
    }

    if (!newStage) return res.status(400).json({ message: 'Bosqich tanlanmagan' });

    // "Ko'tarmadi" — keyingi qo'ng'iroq (sana + vaqt) MAJBURIY (dealSignals)
    let nextCall = null;
    if (existing.stageId !== newStageId && dealSignals.needsNextCall(existing.stage, newStage)) {
      try { nextCall = dealSignals.parseNextCall(req.body.nextCall); } catch (e) { return sendSignalError(res, e); }
    }

    // No-op: already in the requested stage — return as-is, nothing to roll back.
    if (existing.stageId === newStageId) {
      const unchanged = await prisma.deal.findFirst({
        where: { id, tenantId: req.user.tenantId },
        include: { client: clientSelectShort, manager: managerSelect, stage: stageSelect }
      })
      return res.json(unchanged)
    }

    // Bosqich o'tishi — YAGONA servis (src/services/dealStage.js): status/closedAt
    // bosqich bayroqlaridan, tarix, ombor (atomik, shu tranzaksiyada), vazifalar,
    // lid signallari. Zaxira yetmasa yoki biznes qoidasi buzilsa — butun o'tish
    // bekor bo'ladi, kartochka joyida qoladi.
    let signal = null;
    const deal = await prisma.$transaction(async (tx) => {
      // RACE CONDITION ni oldini olish: sdelka holatini tranzaksiya ichida qayta o'qiymiz
      const txDeal = await tx.deal.findFirst({ where: { id, tenantId: req.user.tenantId } })
      if (!txDeal) throw new Error("Sdelka topilmadi")
      if (!canAccessDeal(txDeal, req.userId, req.user?.role, req.user)) {
        throw new Error("Sdelkani allaqachon boshqa menejer o'zlashtirgan")
      }

      // Avtomatika: nasiya turidagi bosqichga o'tganda, alohida "Nasiya"
      // voronkasi (Pipeline.kind = 'nasiya') bo'lsa — sdelka o'sha
      // voronkaning birinchi bosqichiga (utils/deliveryPipelines.js).
      let toStage = newStage;
      if (stageKinds.isNasiya(newStage)) {
        const nasiyaPipeline = await resolveNasiyaPipeline(tx, req.user.tenantId, txDeal.pipelineId || null);
        if (nasiyaPipeline && nasiyaPipeline.stages.length > 0) toStage = nasiyaPipeline.stages[0];
      }

      // Biriktirilmagan sdelkani harakat qilgan xodim o'ziga oladi (admin emas)
      const extraData = {};
      if (!txDeal.managerId && req.user?.role !== 'admin') extraData.managerId = req.userId;
      if (!txDeal.ownerId) extraData.ownerId = extraData.managerId || txDeal.managerId || req.userId;

      const r = await dealStage.applyStageTransition(tx, {
        tenantId: req.user.tenantId, dealId: id, fromStage: existing.stage, toStage,
        userId: req.userId, userName: req.user?.fullName || req.session?.user?.fullName || null,
        source: 'kanban', reason, nextCall, extraData,
        taskDueDate: (dueDate && !isNaN(new Date(dueDate))) ? new Date(dueDate) : undefined,
        taskDueTime: (dueTime && typeof dueTime === 'string' && dueTime.includes(':')) ? dueTime.trim() : undefined,
        include: {
          client: clientSelectFull,
          contact: { include: { company: true } },
          company: true,
          manager: managerSelect,
          owner: managerSelect,
          stage: stageSelect
        }
      });
      signal = r.signal;
      const updated = r.deal;

      // Map contact to client for backwards compatibility
      if (!updated.client && updated.contact) {
        updated.client = {
          id: updated.contact.id,
          name: `${updated.contact.firstName} ${updated.contact.lastName || ''}`.trim(),
          phone: updated.contact.phone,
          phone2: updated.contact.phone2,
          city: updated.contact.city,
          email: updated.contact.email,
          company: updated.contact.company ? updated.contact.company.name : null,
          companyAddress: updated.contact.company ? updated.contact.company.address : null,
          companyPhone: updated.contact.company ? updated.contact.company.phone : null,
          companyWebsite: updated.contact.company ? updated.contact.company.website : null
        };
      }

      await withSignalFields(tx, updated);
      updated.tasks = await tx.task.findMany({
        where: { dealId: id, tenantId: req.user.tenantId },
        select: { id: true, title: true, dueDate: true, dueTime: true, actionType: true, completed: true, createdAt: true, assignedToId: true }
      });
      return updated
    })

    // Transaction muvaffaqiyatli bo'lgandan KEYIN broadcast (rollback da yolg'on event chiqmasligi uchun)
    const broadcast = req.app.get('broadcast');
    if (broadcast) broadcast({ type: 'deal_updated', dealId: deal.id, deal, tenantId: req.user.tenantId });
    dealSignals.afterCommit({ tenantId: req.user.tenantId, dealId: deal.id, result: signal }).catch(() => {});

    res.json(deal)
  } catch (error) {
    if (error.message === "Sdelkani allaqachon boshqa menejer o'zlashtirgan") {
      return res.status(403).json({ message: error.message })
    }
    // Zaxira yetmadi / biznes qoidasi (masalan transport xarajati) — 400,
    // o'tish bekor qilingan, kartochka joyida.
    if (error instanceof StockError || error instanceof StageError) {
      return res.status(error.status || 400).json({
        message: error.message,
        ...(error.requiresTransportExpense ? { requiresTransportExpense: true, dealId: error.dealId } : {})
      })
    }
    if (error.code === 'P2025') return res.status(404).json({ message: 'Sdelka yoki bosqich topilmadi' })
    next(error)
  }
})

// Delete deal
router.delete('/:id', async (req, res, next) => {
  try {
    const existing = await prisma.deal.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId }, include: { stage: stageSelect } })
    if (!existing) return res.status(404).json({ message: 'Sdelka topilmadi' })

    // Ruxsat: `deals.delete`, nasiya/qarzdor bosqichidagi sdelka uchun esa
    // `nasiya.delete` ham yetarli (katalogdagi kalit ilgari hech qayerda
    // tekshirilmasdi — Nasiya bo'limidan o'chirish deals.delete talab qilardi).
    const nasiyaSdelka = stageKinds.qarzliMi(existing.stage);
    if (!hasPermission(req.user, 'deals.delete') && !(nasiyaSdelka && hasPermission(req.user, 'nasiya.delete'))) {
      return res.status(403).json({ message: "Bu amalni bajarishga ruxsatingiz yo'q", permission: nasiyaSdelka ? 'nasiya.delete' : 'deals.delete' })
    }

    if (!canAccessDeal(existing, req.userId, req.user?.role, req.user)) {
      return res.status(403).json({ message: "Boshqa menejer sdelkasini o'chira olmaysiz" })
    }

    // Ombordan yechilgan tovarni qaytarish va o'chirish — BITTA tranzaksiyada
    // (ilgari qaytarish tashqarida edi: o'chirish yiqilsa tovar ikki marta qaytardi).
    const userName = req.user?.fullName || req.session?.user?.fullName || null;
    await prisma.$transaction(async (tx) => {
      await dealStage.returnStockBeforeDelete(tx, existing, { tenantId: req.user.tenantId, userName });
      // Vazifa ilovalari (fayllar) — tasks.js dagi o'chirish bilan bir xil tozalash
      const attachments = await tx.taskAttachment.findMany({ where: { task: { dealId: existing.id } }, select: { fileUrl: true } }).catch(() => []);
      await tx.task.deleteMany({ where: { dealId: existing.id } })
      await tx.activityLog.deleteMany({ where: { dealId: existing.id } })
      await tx.callLog.updateMany({ where: { dealId: existing.id }, data: { dealId: null } }).catch(() => {})
      await tx.deal.delete({ where: { id: existing.id } })
      // Fayllarni tranzaksiya yakunida (xato bo'lsa fayl qoladi, lekin yozuv o'chmaydi)
      setImmediate(() => {
        const fs = require('fs'); const path = require('path');
        const { UPLOADS_DIR } = require('../config/persistentDir');
        for (const a of attachments) {
          if (!a.fileUrl || !a.fileUrl.startsWith('/uploads/tasks/')) continue;
          const p = path.join(UPLOADS_DIR, 'tasks', path.basename(a.fileUrl));
          fs.unlink(p, () => {});
        }
      });
    })
    
    const broadcast = req.app.get('broadcast');
    if (broadcast) broadcast({ type: 'deal_deleted', dealId: Number(req.params.id), tenantId: req.user.tenantId });
    
    res.json({ message: "Sdelka o'chirildi" })
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Sdelka topilmadi' })
    next(error)
  }
})

// Activity log
// Selo AI qo'ng'iroq tavsiyalari va audio kartochkasi — dealId yoki mijoz telefoni bo'yicha to'liq ma'lumot
router.get('/:id/ai-insights', requireDealAccess, async (req, res, next) => {
  try {
    const dealId = Number(req.params.id);
    const deal = await prisma.deal.findFirst({
      where: { id: dealId, tenantId: req.user.tenantId },
      include: { client: true }
    });

    const whereOr = [{ dealId: dealId }];
    if (deal?.client?.phone) {
      whereOr.push({ fromNumber: { contains: deal.client.phone.slice(-9) } });
      whereOr.push({ toNumber: { contains: deal.client.phone.slice(-9) } });
    }
    if (deal?.contactPhone) {
      whereOr.push({ fromNumber: { contains: deal.contactPhone.slice(-9) } });
      whereOr.push({ toNumber: { contains: deal.contactPhone.slice(-9) } });
    }
    // ISM bo'yicha moslashtirilmaydi: "Rustam" degan sdelkaga boshqa
    // Rustamning qo'ng'irog'i, yozuvi va AI tahlili biriktirilib qolardi.
    // Qo'ng'iroq sdelkaga faqat dealId yoki telefon raqami orqali bog'lanadi.

    const insights = await prisma.callLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        OR: whereOr,
        aiSummary: { not: null }
      },
      select: {
        id: true, clientName: true, fromNumber: true, toNumber: true,
        recordingUrl: true, duration: true, transcript: true,
        aiSummary: true, aiSentiment: true, aiScore: true,
        aiCustomerSummary: true, aiOperatorSummary: true, aiRecommendations: true,
        aiAnalyzedAt: true, createdAt: true
      },
      orderBy: { createdAt: 'desc' }
    });

    // (Ilgari bu yerda topilmasa kompaniyaning ENG OXIRGI qo'ng'irog'i
    // qaytarilardi — boshqa mijozning yozuvi va transkripti noto'g'ri
    // sdelkada ko'rinardi. Olib tashlandi: topilmasa — bo'sh ro'yxat.)
    res.json(insights);
  } catch (error) { next(error); }
});

router.get('/:id/activity', requireDealAccess, async (req, res, next) => {
  try {
    const activities = await prisma.activityLog.findMany({
      where: { dealId: Number(req.params.id), tenantId: req.user.tenantId },
      include: { user: managerSelect },
      orderBy: { createdAt: 'desc' }
    })
    res.json(activities)
  } catch (error) { next(error) }
})

router.post('/:id/activity', requireRole('admin', 'manager', 'operator'), requireDealAccess, async (req, res, next) => {
  try {
    const { details } = req.body
    if (typeof details !== 'string' || !details.trim()) return res.status(400).json({ message: 'Izoh mazmuni majburiy' })
    if (details.length > 5000) return res.status(400).json({ message: 'Izoh juda uzun (5000 belgigacha)' })
    const parentDeal = await prisma.deal.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } })
    if (!parentDeal) return res.status(404).json({ message: 'Sdelka topilmadi' })
    const activity = await prisma.activityLog.create({
      data: { action: "Izoh qo'shildi", details, dealId: Number(req.params.id), userId: req.userId, tenantId: req.user.tenantId },
      include: { user: managerSelect }
    })
    
// Active tasks are preserved when posting a note/comment
    res.status(201).json(activity)
  } catch (error) { next(error) }
})

router.delete('/:id/activity/:activityId', requirePermission('deals.edit'), requireDealAccess, async (req, res, next) => {
  try {
    const { activityId } = req.params;
    // SECURITY: faqat SHU sdelkaning "izoh" yozuvi va faqat muallifi yoki
    // admin o'chiradi — tizim yozgan tarix (bosqich o'zgarishi va h.k.)
    // audit izi sifatida o'chirilmaydi.
    const existingActivity = await prisma.activityLog.findFirst({
      where: { id: Number(activityId), tenantId: req.user.tenantId, dealId: req.accessibleDeal.id }
    });
    if (!existingActivity) return res.status(404).json({ message: 'Izoh topilmadi' });
    if (existingActivity.action !== "Izoh qo'shildi") {
      return res.status(403).json({ message: "Tizim yozuvini o'chirib bo'lmaydi" });
    }
    if (req.user.role !== 'admin' && existingActivity.userId !== req.userId) {
      return res.status(403).json({ message: "Faqat o'z izohingizni o'chira olasiz" });
    }
    await prisma.activityLog.delete({
      where: { id: Number(activityId) }
    });
    res.json({ message: "Izoh o'chirildi" });
  } catch (error) { next(error) }
})

// Get installments
router.get('/:id/installments', requireDealAccess, async (req, res, next) => {
  try {
    const installments = await prisma.installment.findMany({
      where: { dealId: Number(req.params.id), tenantId: req.user.tenantId },
      orderBy: { dueDate: 'asc' }
    });
    res.json(installments);
  } catch (error) { next(error); }
});

// ═══ TO'LOVLAR DAFTARI (1-to'lov, 2-to'lov, ...) ═════════════════════
// Sdelka summasi bo'lib-bo'lib to'lanadi (masalan 50% boshlang'ich,
// qolgani topshirilganda). Mantiq: src/services/dealPayments.js.
const { requireModule: requireEditionModule } = require('../config/edition');
const paymentsModule = requireEditionModule('payments');   // faqat 'selo' tarifida

async function requirePaymentDeal(req, res, next) {
  try {
    const deal = await loadAccessibleDeal(req.params.id, req.user, {
      amount: true, paidAmount: true, currency: true, title: true, productName: true, createdAt: true, updatedAt: true
    });
    if (!deal) return res.status(404).json({ message: 'Sdelka topilmadi' });
    req.accessibleDeal = deal;
    next();
  } catch (e) { next(e); }
}
// Sdelka valyutasida: so'm — butun, $/€ — sentgacha
const soM = (n, ccy) => (Number(n) || 0).toLocaleString('ru-RU', { maximumFractionDigits: ccy && ccy !== 'UZS' ? 2 : 0 }) + ' ' + ({ UZS: "so'm", USD: '$', EUR: '€' }[ccy || 'UZS'] || ccy);

router.get('/:id/payments', paymentsModule, requirePaymentDeal, async (req, res, next) => {
  try {
    res.json(await dealPayments.list(req.user.tenantId, req.accessibleDeal));
  } catch (error) { next(error); }
});

// Operator ham kiritadi (sdelkani tahrirlash huquqi bo'lsa) — pulni qabul
// qilgan odam shu yerning o'zida yozib qo'yadi.
router.post('/:id/payments', paymentsModule, requirePermission('deals.edit'), requirePaymentDeal, async (req, res, next) => {
  try {
    const b = req.body || {};
    const deal = req.accessibleDeal;
    const r = await dealPayments.add({
      tenantId: req.user.tenantId, deal, userId: req.user.id,
      amount: b.amount, paidAt: b.paidAt, method: b.method, note: b.note
    });
    const ccy = deal.currency || 'UZS';
    const izoh = `${r.n}-to'lov: ${soM(r.payment.amount, ccy)}` +
      (r.payment.note ? ` (${r.payment.note})` : '') +
      ` — jami ${soM(r.paid, ccy)} / ${soM(r.total, ccy)}` + (r.fullyPaid ? " · to'liq to'landi" : '');
    await logActivity(deal.id, req.user.id, 'PAYMENT_ADDED', izoh, req.user.tenantId);
    logAudit('DEAL_PAYMENT_ADDED', `Sdelka #${deal.id}: ${izoh}`, req.user.id, req.user.email, req.ip);
    res.status(201).json({ message: `${r.n}-to'lov qo'shildi`, ...(await dealPayments.list(req.user.tenantId, { ...deal, paidAmount: r.paid })) });
  } catch (error) { next(error); }
});

// O'chirish — faqat admin/menejer: pul yozuvini kiritgan xodimning o'zi
// izsiz o'chirib yubora olmasin. Har o'chirish audit jurnaliga tushadi.
router.delete('/:id/payments/:paymentId', paymentsModule, requireRole('admin', 'manager'), requirePaymentDeal, async (req, res, next) => {
  try {
    const paymentId = Number(req.params.paymentId);
    if (!Number.isInteger(paymentId) || paymentId <= 0) return res.status(400).json({ message: "Noto'g'ri to'lov" });
    const deal = req.accessibleDeal;
    const r = await dealPayments.remove({ tenantId: req.user.tenantId, dealId: deal.id, paymentId });
    const ccy = deal.currency || 'UZS';
    const izoh = `To'lov o'chirildi: ${soM(r.payment.amount, ccy)}` + (r.payment.note ? ` (${r.payment.note})` : '') + ` — jami to'langan ${soM(r.paid, ccy)}`;
    await logActivity(deal.id, req.user.id, 'PAYMENT_DELETED', izoh, req.user.tenantId);
    logAudit('DEAL_PAYMENT_DELETED', `Sdelka #${deal.id}: ${izoh}`, req.user.id, req.user.email, req.ip);
    res.json({ message: "To'lov o'chirildi", ...(await dealPayments.list(req.user.tenantId, { ...deal, paidAmount: r.paid })) });
  } catch (error) { next(error); }
});

// Save/replace installments
router.post('/:id/installments', requirePermission('nasiya.edit'), requireDealAccess, async (req, res, next) => {
  // Jadval — faqat oylar va muddatlar. Oylarning "to'langan"ligi bu yerdan
  // BELGILANMAYDI: u to'lov reestridan (DealPayment) qayta hisoblanadi
  // (src/services/nasiyaSchedule.js). Ilgari bu yerda `paid` belgisi
  // paidAmount'ni o'zgartirardi va Nasiya sahifasidagi to'lovlar bilan
  // ikki marta sanalardi. To'lov — "To'lov qo'shish" orqali.
  try {
    const tenantId = req.user.tenantId;
    const dealId = Number(req.params.id);
    const { installments } = req.body;
    const parentDeal = await prisma.deal.findFirst({ where: { id: dealId, tenantId } });
    if (!parentDeal) return res.status(404).json({ message: 'Sdelka topilmadi' });
    if (!Array.isArray(installments)) return res.status(400).json({ message: "Jadval noto'g'ri" });
    if (installments.length > 120) return res.status(400).json({ message: "Jadval 120 oydan oshmasin" });
    const sched = require('../services/nasiyaSchedule');
    const rows = installments.map((inst) => {
      const key = sched.dayKey(inst.dueDate);
      const due = key ? sched.dateOfKey(key) : null;
      if (!due) throw new InstallmentError("To'lov sanasi noto'g'ri");
      const amount = Number(inst.amount);
      if (!Number.isFinite(amount) || amount < 0) throw new InstallmentError("To'lov summasi manfiy bo'lishi mumkin emas");
      return { dueDate: due, amount, month: inst.month ? String(inst.month).slice(0, 40) : sched.monthLabel(key), notes: inst.notes ? String(inst.notes).slice(0, 300) : null, productName: inst.productName || parentDeal.productName || null };
    });
    const total = rows.reduce((s, r) => s + r.amount, 0);
    if (total > (Number(parentDeal.amount) || 0) + 0.5) {
      return res.status(400).json({ message: "Jadval yig'indisi sdelka summasidan oshib ketdi — avval sdelka summasini tuzating" });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.installment.deleteMany({ where: { tenantId, dealId } });
      await tx.task.deleteMany({ where: { tenantId, dealId, actionType: NASIYA_REMINDER_ACTION, completed: false } });
      for (const r of rows) await tx.installment.create({ data: { tenantId, dealId, ...r } });
      const rb = await sched.rebalance(tx, tenantId, dealId);
      for (const it of rb.installments) {
        if (it.paid) continue;
        await tx.task.create({ data: {
          tenantId, dealId, clientId: parentDeal.clientId, assignedToId: parentDeal.managerId || req.userId,
          title: `Nasiya to'lovi: ${sched.dayKey(it.dueDate)}`,
          description: `${parentDeal.productName || 'Shartnoma'} · ${it.month || ''}. Mijozga to'lov kunini eslating.`,
          dueDate: new Date(new Date(it.dueDate).getTime() - 3 * 86400000), dueTime: '10:00',
          actionType: NASIYA_REMINDER_ACTION, priority: 'high'
        } });
      }
      return rb.installments;
    });
    notifyDashboard(req, 'nasiya_schedule', { dealId });
    res.json(result);
  } catch (error) {
    if (error instanceof InstallmentError) return res.status(400).json({ message: error.message });
    next(error);
  }
});
// Add transport/delivery expense linked to deal
router.post('/:id/expenses', requirePermission('expenses.create'), requireDealAccess, async (req, res, next) => {
  try {
    const dealId = Number(req.params.id);
    const { amount, description } = req.body;

    const numAmt = Number(amount);
    if (amount === undefined || amount === null || amount === '' || isNaN(numAmt) || numAmt < 0) {
      return res.status(400).json({ message: "Xarajat summasi 0 yoki undan yuqori bo'lishi kerak" });
    }

    const trimmedDesc = (description || '').trim();
    if (!trimmedDesc || trimmedDesc.length < 3) {
      return res.status(400).json({ message: "Izoh (masalan: 'Mijoz o'zi olib ketdi' yoki 'Shopirga yo'lkiro') kiritilishi shart" });
    }

    const deal = await prisma.deal.findFirst({
      where: { id: dealId, tenantId: req.user.tenantId },
      include: { client: true, manager: true }
    });

    if (!deal) {
      return res.status(404).json({ message: "Sdelka topilmadi" });
    }

    const clientName = deal.client?.name || deal.name || `Sdelka #${dealId}`;
    const fullDesc = `🚚 Transport (Sdelka #${dealId} · ${clientName}): ${trimmedDesc}`;

    const expense = await prisma.expense.create({
      data: {
        tenantId: req.user.tenantId,
        description: fullDesc,
        amount: numAmt,
        category: 'Transport',
        date: new Date(),
        createdById: req.userId
      },
      include: { createdBy: { select: { id: true, fullName: true, email: true } } }
    });

    const updatedNotes = (deal.notes ? deal.notes + '\n' : '') + `[🚚 Transport] ${numAmt.toLocaleString('uz-UZ')} so'm (${trimmedDesc})`;
    await prisma.deal.update({
      where: { id: dealId },
      data: {
        deliveryPrice: numAmt,
        notes: updatedNotes
      }
    });

    await logActivity(dealId, req.userId, 'TRANSPORT_EXPENSE_ADDED', `🚚 Transport: ${numAmt.toLocaleString('uz-UZ')} so'm (${trimmedDesc})`, req.user.tenantId);

    res.status(201).json({ success: true, expense, notes: updatedNotes });
  } catch (error) {
    next(error);
  }
});

module.exports = router
