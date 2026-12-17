/**
 * Professional Excel Export — Ko'p varaqli hisobot
 * GET /api/export/excel?filter=month&startDate=&endDate=&sheets=leads,won,...
 * GET /api/export/summary?filter=month — har varaqdagi qatorlar soni
 */
const router = require('express').Router()
const XLSX   = require('xlsx')
const prisma = require('../config/database')
const { protect, requireRole } = require('../middleware/auth')
const { sendServerError } = require('../utils/response');
const { getDateRange, monthKey } = require('../utils/dateRange');
const { isWonDeal, wonDealWhere } = require('../utils/dealStatus');
const { hasModule } = require('../config/edition');
const currency = require('../services/currency');

router.use(protect)
router.use(requireRole('admin'))

// ── helpers ──────────────────────────────────────────────────────────────────
const fmt  = (n) => Number(n || 0).toLocaleString('uz-UZ')
const fmtD = (d) => d ? new Date(d).toLocaleDateString('uz-UZ') : ''
const fmtDT= (d) => d ? new Date(d).toLocaleString('uz-UZ')  : ''

/** header style: bold, colored bg, white text */
function hStyle(hex = '1E3A5F') {
  return {
    font:      { bold: true, color: { rgb: 'FFFFFF' }, sz: 11 },
    fill:      { patternType: 'solid', fgColor: { rgb: hex } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: {
      top:    { style: 'thin', color: { rgb: 'AAAAAA' } },
      bottom: { style: 'thin', color: { rgb: 'AAAAAA' } },
      left:   { style: 'thin', color: { rgb: 'AAAAAA' } },
      right:  { style: 'thin', color: { rgb: 'AAAAAA' } },
    }
  }
}

/** alternate row style */
function rowStyle(even) {
  return {
    fill: { patternType: 'solid', fgColor: { rgb: even ? 'EBF2FA' : 'FFFFFF' } },
    alignment: { vertical: 'center' },
    border: {
      top:    { style: 'thin', color: { rgb: 'DDDDDD' } },
      bottom: { style: 'thin', color: { rgb: 'DDDDDD' } },
      left:   { style: 'thin', color: { rgb: 'DDDDDD' } },
      right:  { style: 'thin', color: { rgb: 'DDDDDD' } },
    }
  }
}

/**
 * Build a styled worksheet from headers + rows array-of-arrays.
 * headers: [{label, width}]
 * rows:    array of arrays (values matching header columns)
 * headerHex: header background color
 */
function buildSheet(headers, rows, headerHex) {
  const ws = {}
  const R0 = 0   // header row index

  // write headers
  headers.forEach((h, c) => {
    const addr = XLSX.utils.encode_cell({ r: R0, c })
    ws[addr] = { v: h.label, t: 's', s: hStyle(headerHex) }
  })

  // write data rows
  rows.forEach((row, ri) => {
    const r = R0 + 1 + ri
    row.forEach((val, c) => {
      const addr = XLSX.utils.encode_cell({ r, c })
      const isNum = typeof val === 'number'
      ws[addr] = { v: val ?? '', t: isNum ? 'n' : 's', s: rowStyle(ri % 2 === 0) }
    })
  })

  // range
  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: rows.length, c: headers.length - 1 }
  })

  // column widths
  ws['!cols'] = headers.map(h => ({ wch: h.width || 18 }))

  // freeze top row — correct SheetJS syntax
  ws['!sheetviews'] = [{ state: 'frozen', ySplit: 1, topLeftCell: 'A2' }]

  return ws
}

// ── STATUS labels ────────────────────────────────────────────────────────────
const STATUS_LABEL = {
  new: 'Yangi', contacted: 'Bog\'landi', negotiating: 'Muzokaralar',
  won: 'Yutildi', lost: 'Yo\'qotildi', delivered: 'Yetkazildi',
  completed: 'Bajarildi'
}

// ─────────────────────────────────────────────────────────────────────────────
// VARAQLAR — foydalanuvchi qaysilarini yuklab olishni o'zi tanlaydi
// (Tahlil → Sozlash → "Yuklab olish"). Har biri: { label, module?, count, build }.
// `sheets` parametri berilmasa — avvalgi to'liq hisobot (DEFAULT_SHEETS).
// ─────────────────────────────────────────────────────────────────────────────
const SOURCE_LABEL = {
  instagram: 'Instagram', target: 'Target (Meta)', meta: 'Target (Meta)', telegram: 'Telegram',
  phone: 'Telefon', telefon: 'Telefon', sayt: 'Sayt orqali', website: 'Sayt orqali',
  office: 'Ofis', ofis: 'Ofis', oddiy: 'Oddiy', import: 'Excel importi'
}
const sourceLabel = (s) => SOURCE_LABEL[String(s || '').toLowerCase()] || (s || '')
const CALL_TYPE = { incoming: 'Kiruvchi', outgoing: 'Chiquvchi', missed: "O'tkazib yuborilgan" }
const CALL_STATUS = { answered: 'Javob berildi', completed: 'Yakunlandi', missed: "O'tkazib yuborildi", busy: 'Band', failed: 'Ulanmadi', rejected: 'Rad etildi', ringing: "Jiringlamoqda" }
const fmtDur = (sec) => { const s = Math.max(0, Number(sec) || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
// Excel katagi 32 767 belgidan oshmasin (uzun transkriptlar)
const cell = (v) => { const s = v == null ? '' : String(v); return s.length > 32000 ? s.slice(0, 32000) + '…' : s }
const dealStage = (d) => d.stage?.isWon ? 'Sotildi' : (d.stage?.isLost ? 'Rad etildi' : 'Jarayonda')

function wonPeriodWhere(dateFilter) {
  // Sotuv sanasi — closedAt; eski yozuvlarda bo'lmasa yaratilgan sana
  return dateFilter ? { OR: [{ closedAt: dateFilter }, { closedAt: null, createdAt: dateFilter }] } : {}
}

const SHEETS = {
  leads: {
    label: 'Leadlar',
    where: (c) => c.dateWh,
    count: (c) => prisma.deal.count({ where: c.dateWh }),
    async build(c) {
      const deals = await prisma.deal.findMany({
        where: c.dateWh,
        include: {
          client: { select: { name: true, phone: true } },
          manager: { select: { fullName: true, email: true } },
          stage: { select: { name: true, isWon: true, isLost: true } },
          pipeline: { select: { name: true } }
        },
        orderBy: { createdAt: 'desc' }
      })
      const headers = [
        { label: '№', width: 5 }, { label: 'Mijoz', width: 22 }, { label: 'Telefon', width: 16 },
        { label: 'Manba', width: 14 }, { label: 'Qiziqish / mahsulot', width: 24 }, { label: 'Bosqich', width: 16 },
        { label: 'Natija', width: 12 }, { label: "Mas'ul", width: 20 }, { label: 'Voronka', width: 16 }, { label: 'Kelgan sana', width: 18 }
      ]
      const rows = deals.map((d, i) => [
        i + 1, d.client?.name || '', d.client?.phone || '', sourceLabel(d.source), d.productName || '',
        d.stage?.name || '', dealStage(d), d.manager?.fullName || d.manager?.email || '', d.pipeline?.name || '', fmtDT(d.createdAt)
      ])
      return buildSheet(headers, rows, '2563EB')
    }
  },

  won: {
    label: 'Sotib olganlar',
    count: (c) => prisma.deal.count({ where: { tenantId: c.tenantId, AND: [wonDealWhere(), wonPeriodWhere(c.dateFilter)] } }),
    async build(c) {
      const raw = await prisma.deal.findMany({
        where: { tenantId: c.tenantId, AND: [wonDealWhere(), wonPeriodWhere(c.dateFilter)] },
        include: {
          client: { select: { name: true, phone: true } },
          manager: { select: { fullName: true, email: true } },
          stage: { select: { name: true, isWon: true, isLost: true } }
        },
        orderBy: [{ closedAt: 'desc' }, { createdAt: 'desc' }]
      })
      const fx = await c.fx()
      const deals = fx.normalizeDeals(raw)
      const cur = fx.symbol
      const headers = [
        { label: '№', width: 5 }, { label: 'Mijoz', width: 22 }, { label: 'Telefon', width: 16 },
        { label: 'Mahsulot', width: 24 }, { label: 'Soni', width: 8 }, { label: `Summa (${cur})`, width: 16 },
        { label: `To'langan (${cur})`, width: 16 }, { label: `Qoldiq (${cur})`, width: 16 }, { label: 'Manba', width: 14 },
        { label: "Mas'ul", width: 20 }, { label: 'Sotilgan sana', width: 16 }
      ]
      const rows = deals.map((d, i) => [
        i + 1, d.client?.name || '', d.client?.phone || '', d.productName || '', Number(d.quantity || 1),
        Number(d.amount || 0), Number(d.paidAmount || 0), Number((d.amount || 0) - (d.paidAmount || 0)),
        sourceLabel(d.source), d.manager?.fullName || d.manager?.email || '', fmtD(d.closedAt || d.createdAt)
      ])
      rows.push(['', 'JAMI', '', '', deals.reduce((s, d) => s + Number(d.quantity || 1), 0),
        deals.reduce((s, d) => s + Number(d.amount || 0), 0), deals.reduce((s, d) => s + Number(d.paidAmount || 0), 0),
        deals.reduce((s, d) => s + Number((d.amount || 0) - (d.paidAmount || 0)), 0), '', '', ''])
      return buildSheet(headers, rows, '059669')
    }
  },

  deals: {
    label: 'Sdelkalar (moliya)',
    count: (c) => prisma.deal.count({ where: c.dateWh }),
    async build(c) {
      // Summalar ASOSIY valyutada (har sdelka o'z sanasidagi Markaziy bank
      // kursi bilan) — aralash so'm/$ ni ustma-ust qo'shib bo'lmaydi.
      const fx = await c.fx()
      const cur = fx.symbol
      const rawDeals = await prisma.deal.findMany({
        where: c.dateWh,
        include: {
          client: { select: { name: true, phone: true } },
          manager: { select: { fullName: true, email: true } },
          stage: { select: { name: true, isWon: true, isLost: true } },
          pipeline: { select: { name: true } }
        },
        orderBy: { createdAt: 'desc' }
      })
      const deals = fx.normalizeDeals(rawDeals)
      const headers = [
        { label: '№', width: 5 }, { label: 'Mahsulot', width: 22 }, { label: 'Mijoz', width: 20 }, { label: 'Telefon', width: 15 },
        { label: 'Menejer', width: 20 }, { label: `Summa (${cur})`, width: 18 }, { label: `To'lov (${cur})`, width: 18 },
        { label: `Qoldiq (${cur})`, width: 18 }, { label: 'Asl summa', width: 18 }, { label: 'Holat', width: 14 },
        { label: 'Bosqich', width: 16 }, { label: 'Voronka', width: 16 }, { label: 'Yaratildi', width: 16 }
      ]
      const rows = deals.map((d, i) => [
        i + 1, d.productName, d.client?.name || '', d.client?.phone || '', d.manager?.fullName || d.manager?.email || '',
        Number(d.amount || 0), Number(d.paidAmount || 0), Number((d.amount || 0) - (d.paidAmount || 0)),
        d._origCurrency ? `${rawDeals[i].amount} ${d._origCurrency}` : '',
        STATUS_LABEL[d.status] || d.status, d.stage?.name || '', d.pipeline?.name || '', fmtD(d.createdAt)
      ])
      rows.push(['', 'JAMI', '', '', '',
        deals.reduce((s, d) => s + Number(d.amount || 0), 0),
        deals.reduce((s, d) => s + Number(d.paidAmount || 0), 0),
        deals.reduce((s, d) => s + Number((d.amount || 0) - (d.paidAmount || 0)), 0),
        '', '', '', '', ''])
      return buildSheet(headers, rows, '1E3A5F')
    }
  },

  clients: {
    label: 'Mijozlar',
    count: (c) => prisma.client.count({ where: c.dateWh }),
    async build(c) {
      const clients = await prisma.client.findMany({
        where: c.dateWh,
        include: { owner: { select: { fullName: true } } },
        orderBy: { createdAt: 'desc' }
      })
      const headers = [
        { label: '№', width: 5 }, { label: 'Ism', width: 22 }, { label: 'Telefon', width: 15 }, { label: 'Email', width: 22 },
        { label: 'Kompaniya', width: 20 }, { label: 'Shahar', width: 14 }, { label: "Qarz (so'm)", width: 18 },
        { label: "Mas'ul", width: 20 }, { label: 'Yaratildi', width: 16 }
      ]
      const rows = clients.map((cl, i) => [
        i + 1, cl.name, cl.phone || '', cl.email || '', cl.company || '', cl.city || '', Number(cl.debt || 0), cl.owner?.fullName || '', fmtD(cl.createdAt)
      ])
      return buildSheet(headers, rows, '15618A')
    }
  },

  calls: {
    label: "Qo'ng'iroqlar (ovozli yozuvlar)", // Excel varaq nomi ≤ 31 belgi
    module: 'telephony',
    count: (c) => prisma.callLog.count({ where: c.dateWh }),
    async build(c) {
      const calls = await prisma.callLog.findMany({
        where: c.dateWh,
        include: { manager: { select: { fullName: true, email: true } }, client: { select: { name: true } } },
        orderBy: { createdAt: 'desc' }
      })
      // Nisbiy yozuv havolasi (/uploads/...) — Excel'da bosiladigan to'liq manzil
      const base = (process.env.PUBLIC_BASE_URL || `${c.req.protocol}://${c.req.get('host')}`).replace(/\/+$/, '')
      const link = (u) => !u ? '' : (/^https?:\/\//i.test(u) ? u : base + (u.startsWith('/') ? u : '/' + u))
      const headers = [
        { label: '№', width: 5 }, { label: 'Sana', width: 18 }, { label: 'Turi', width: 14 }, { label: 'Kimdan', width: 16 },
        { label: 'Kimga', width: 16 }, { label: 'Mijoz', width: 20 }, { label: 'Xodim', width: 20 }, { label: 'Davomiyligi', width: 12 },
        { label: 'Holat', width: 16 }, { label: 'Ovozli yozuv', width: 40 }, { label: 'AI xulosa', width: 40 }, { label: 'Suhbat matni', width: 60 }
      ]
      const rows = calls.map((k, i) => [
        i + 1, fmtDT(k.startedAt || k.createdAt), CALL_TYPE[k.type] || k.type, k.fromNumber || '', k.toNumber || '',
        k.client?.name || k.clientName || '', k.manager?.fullName || k.manager?.email || '', fmtDur(k.duration),
        CALL_STATUS[k.status] || k.status, link(k.recordingUrl), cell(k.aiSummary), cell(k.transcript)
      ])
      return buildSheet(headers, rows, '7C3AED')
    }
  },

  expenses: {
    label: 'Xarajatlar',
    module: 'expenses',
    // Xarajatning davri — o'z sanasi (`date`), kiritilgan vaqti emas
    count: (c) => prisma.expense.count({ where: c.dateFilter ? { date: c.dateFilter, tenantId: c.tenantId } : { tenantId: c.tenantId } }),
    async build(c) {
      const expenses = await prisma.expense.findMany({
        where: c.dateFilter ? { date: c.dateFilter, tenantId: c.tenantId } : { tenantId: c.tenantId },
        include: { createdBy: { select: { fullName: true } } },
        orderBy: { date: 'desc' }
      })
      const CAT_LABEL = { salary: 'Maosh', rent: 'Ijara', ads: 'Reklama', logistics: 'Logistika', equipment: 'Uskunalar', other: 'Boshqa' }
      const headers = [
        { label: '№', width: 5 }, { label: 'Tavsif', width: 28 }, { label: 'Kategoriya', width: 16 },
        { label: "Summa (so'm)", width: 18 }, { label: 'Sana', width: 14 }, { label: "Kim qo'shdi", width: 20 }
      ]
      const rows = expenses.map((e, i) => [i + 1, e.description, CAT_LABEL[e.category] || e.category, Number(e.amount || 0), fmtD(e.date), e.createdBy?.fullName || ''])
      rows.push(['', 'JAMI', '', expenses.reduce((s, e) => s + Number(e.amount || 0), 0), '', ''])
      return buildSheet(headers, rows, '8B1A1A')
    }
  },

  marketing: {
    label: 'Marketing',
    count: (c) => prisma.marketingLog.count({ where: c.dateFilter ? { date: c.dateFilter, tenantId: c.tenantId } : { tenantId: c.tenantId } }),
    async build(c) {
      const mktLogs = await prisma.marketingLog.findMany({
        where: c.dateFilter ? { date: c.dateFilter, tenantId: c.tenantId } : { tenantId: c.tenantId },
        orderBy: { date: 'desc' }
      })
      const CH_LABEL = { instagram: 'Instagram', facebook: 'Facebook', google: 'Google', tiktok: 'TikTok', other: 'Boshqa' }
      const headers = [
        { label: '№', width: 5 }, { label: 'Sana', width: 14 }, { label: 'Kanal', width: 14 }, { label: 'Kampaniya', width: 22 },
        { label: "Xarajat (so'm)", width: 18 }, { label: 'Leadlar', width: 12 }, { label: "CPL (so'm)", width: 16 }, { label: 'Izoh', width: 24 }
      ]
      const rows = mktLogs.map((m, i) => [
        i + 1, fmtD(m.date), CH_LABEL[m.channel] || m.channel, m.campaign || '', Number(m.spent || 0), Number(m.leads || 0),
        m.leads > 0 ? Math.round(m.spent / m.leads) : 0, m.notes || ''
      ])
      const totalSpent = mktLogs.reduce((s, m) => s + Number(m.spent || 0), 0)
      const totalLeads = mktLogs.reduce((s, m) => s + Number(m.leads || 0), 0)
      rows.push(['', 'JAMI', '', '', totalSpent, totalLeads, totalLeads > 0 ? Math.round(totalSpent / totalLeads) : 0, ''])
      return buildSheet(headers, rows, '5B2D8E')
    }
  },

  kpi: {
    label: 'Menejerlar KPI',
    count: (c) => prisma.user.count({ where: { isActive: true, tenantId: c.tenantId } }),
    async build(c) {
      const fx = await c.fx()
      const cur = fx.symbol
      const deals = fx.normalizeDeals(await prisma.deal.findMany({
        where: c.dateWh, include: { stage: { select: { isWon: true, isLost: true } } }
      }))
      // Barcha faol xodimlar — operatorlar ham sotadi (Oylik & KPI sahifasi bilan bir xil)
      const managers = await prisma.user.findMany({
        where: { isActive: true, tenantId: c.tenantId },
        include: { managerSalary: true, managerFines: true },
        orderBy: { fullName: 'asc' }
      })
      const joriyOy = monthKey(new Date())
      const mgrMap = {}, wonMap = {}
      for (const d of deals) {
        const k = d.managerId
        if (!mgrMap[k]) mgrMap[k] = { count: 0, amount: 0, paid: 0 }
        mgrMap[k].count++
        mgrMap[k].amount += Number(d.amount || 0)
        mgrMap[k].paid += Number(d.paidAmount || 0)
        // Yutilgan — bosqich bayrog'i bo'yicha (utils/dealStatus.js)
        if (isWonDeal(d)) wonMap[k] = (wonMap[k] || 0) + 1
      }
      const headers = [
        { label: '№', width: 5 }, { label: 'Menejer', width: 22 }, { label: 'Email', width: 24 }, { label: 'Rol', width: 12 },
        { label: 'Sdelkalar', width: 12 }, { label: 'Yutilgan', width: 12 }, { label: 'Konversiya %', width: 14 },
        { label: `Jami summa (${cur})`, width: 18 }, { label: `To'langan (${cur})`, width: 18 },
        { label: "Base maosh (so'm)", width: 16 }, { label: "Avans (so'm)", width: 14 }, { label: "Jarimalar, joriy oy (so'm)", width: 18 }
      ]
      const rows = managers.map((m, i) => {
        const md = mgrMap[m.id] || { count: 0, amount: 0, paid: 0 }
        const won = wonMap[m.id] || 0
        const fines = m.managerFines.filter(f => f.month === joriyOy).reduce((s, f) => s + Number(f.amount || 0), 0)
        return [
          i + 1, m.fullName || '', m.email, m.role === 'admin' ? 'Administrator' : m.role === 'operator' ? 'Operator' : 'Menejer',
          md.count, won, md.count > 0 ? Math.round((won / md.count) * 100) : 0, Number(md.amount), Number(md.paid),
          Number(m.managerSalary?.baseSalary || 0), Number(m.managerSalary?.advance || 0), Number(fines)
        ]
      })
      return buildSheet(headers, rows, '1A6B1A')
    }
  },

  warehouse: {
    label: 'Ombor',
    module: 'warehouse',
    count: (c) => prisma.warehouseStock.count({ where: { tenantId: c.tenantId } }),
    async build(c) {
      const stocks = await prisma.warehouseStock.findMany({ where: { tenantId: c.tenantId }, orderBy: [{ warehouse: 'asc' }, { productName: 'asc' }] })
      const headers = [{ label: '№', width: 5 }, { label: 'Mahsulot', width: 26 }, { label: 'Ombor', width: 18 }, { label: 'Zaxira (dona)', width: 16 }]
      const rows = stocks.map((s, i) => [i + 1, s.productName, s.warehouse, Number(s.stock || 0)])
      return buildSheet(headers, rows, '7B4B00')
    }
  }
}
const DEFAULT_SHEETS = ['deals', 'clients', 'expenses', 'marketing', 'kpi', 'warehouse']

function availableSheets() {
  return Object.keys(SHEETS).filter(k => !SHEETS[k].module || hasModule(SHEETS[k].module))
}

function exportContext(req) {
  const tenantId = req.user.tenantId
  // utils/dateRange.js — Tahlil sahifasi bilan bir xil davr filtri
  const dateFilter = getDateRange(req.query.filter || 'month', req.query)
  let fxP = null
  return {
    req, tenantId, dateFilter,
    dateWh: dateFilter ? { createdAt: dateFilter, tenantId } : { tenantId },
    fx: () => (fxP = fxP || currency.context(tenantId))
  }
}

// GET /api/export/summary?filter=... — har bir varaqda nechta qator bo'ladi
// (yuklab olishdan oldin "Leadlar — 34 ta" ko'rinishi uchun)
router.get('/summary', async (req, res) => {
  try {
    const c = exportContext(req)
    const keys = availableSheets()
    const counts = await Promise.all(keys.map(k => SHEETS[k].count(c).catch(() => null)))
    res.json({ sheets: keys.map((k, i) => ({ key: k, label: SHEETS[k].label, count: counts[i] })) })
  } catch (err) {
    sendServerError(res, err)
  }
})

// GET /api/export/excel?filter=month&sheets=leads,won,calls
router.get('/excel', async (req, res) => {
  try {
    const avail = availableSheets()
    let keys
    if (req.query.sheets) {
      keys = [...new Set(String(req.query.sheets).split(',').map(s => s.trim()).filter(Boolean))]
      const bad = keys.filter(k => !avail.includes(k))
      if (bad.length) return res.status(400).json({ message: "Noma'lum yoki tarifda yo'q bo'lim: " + bad.join(', ') })
      if (!keys.length) return res.status(400).json({ message: 'Kamida bitta bo\'limni tanlang' })
    } else {
      keys = DEFAULT_SHEETS.filter(k => avail.includes(k))
    }

    const c = exportContext(req)
    const wb = XLSX.utils.book_new()
    for (const k of keys) {
      XLSX.utils.book_append_sheet(wb, await SHEETS[k].build(c), SHEETS[k].label.slice(0, 31))
    }

    const today = new Date().toISOString().slice(0, 10)
    const name = keys.length === 1 ? SHEETS[keys[0]].label.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') : 'Hisobot'
    const fname = `SELO_${name}_${today}.xlsx`
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellStyles: true })
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.send(buf)
  } catch (err) {
    console.error('Excel export error:', err)
    sendServerError(res, err)
  }
})

module.exports = router
