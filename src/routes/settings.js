const express = require('express')
const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const prisma = require('../config/database')
const { protect, requireRole } = require('../middleware/auth')
const { sendServerError } = require('../utils/response');

// SECURITY: Markazlashtirilgan parol kuchlilik tekshiruvi — barcha joyda
// bir xil talablar: kamida 8 belgi, 1 katta harf, 1 raqam.
// Parol siyosati — yagona manba: src/utils/password.js
const { validatePassword } = require('../utils/password');

// Email/parol kiritilmasa (ixtiyoriy maydonlar — "Jamoa va rollar" bo'limida
// admin xodimni tezda, keyinroq to'ldirsa ham bo'ladigan minimal ma'lumot
// bilan qo'sha olishi uchun) avtomatik, xavfsiz qiymatlar yaratiladi.
function generatePlaceholderEmail() {
  return `xodim-${Date.now()}${crypto.randomBytes(3).toString('hex')}@noemail.selo.internal`;
}
function generateStrongPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%';
  const all = upper + lower + digits;
  const pick = (chars) => chars[crypto.randomInt(chars.length)];
  let pwd = pick(upper) + pick(digits) + pick(special);
  for (let i = 0; i < 7; i++) pwd += pick(all);
  return pwd.split('').sort(() => crypto.randomInt(2) - 0.5).join('');
}

// Tarif (edition) gating: tarifda yo'q modul sozlamasini API orqali ham
// yozib bo'lmasin (ilgari faqat UI'da yashirilgan edi).
const { requireModule } = require('../config/edition')
const { logAudit } = require('../middleware/auditLog')
const router = express.Router()
router.use(protect)

// ── COMPANY SETTINGS (har bir tashkilot/tenant o'zining qatoriga ega) ──
async function getCompanySettings(tenantId) {
  const tid = tenantId || 1;
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: tid } })
    return settings || { id: null, tenantId: tid, companyName: 'Selo CRM', currency: 'UZS', logoUrl: null }
  } catch (e) {
    return { id: null, tenantId: tid, companyName: 'Selo CRM', currency: 'UZS', logoUrl: null }
  }
}

// ── SECURITY: CompanySettings'ni brauzerga qaytarish ──
// Qatorda integratsiya sirlari (Telegram sessiyasi, Meta/Wazzup/Umnico
// tokenlari, ATS va AI kalitlari) saqlanadi. Ular HECH QACHON JSON API
// orqali qaytarilmaydi — faqat "ulanganmi" degan bayroqlar. Admin bo'lmagan
// foydalanuvchiga esa faqat ko'rinish uchun kerakli maydonlar beriladi.
const SECRET_SETTINGS_FIELDS = [
  'telegramSessionString', 'telegramApiHash', 'instagramAccessToken',
  'wazzupApiKey', 'umnicoApiToken', 'moizvonkiApiKey', 'telephonyApiKey',
  'telephonyApiSecret', 'aiDeepseekKey', 'aiXaiKey', 'aiGeminiKey',
  'aiOpenaiKey', 'aiClaudeKey', 'eskizPassword', 'eskizToken', 'siteFormKey'
];
const PUBLIC_SETTINGS_FIELDS = [
  'id', 'tenantId', 'companyName', 'currency', 'logoUrl', 'mandatoryFields',
  'dealFormConfig', 'dashboardLayout', 'warehouseConfig', 'leadAnalyticsMode',
  'expenseCategories', 'kpiConfig', 'onboardingDismissed', 'cardConfig',
  'instagramAiEnabled', 'leadAssignMode', 'updatedAt'
];

function toSafeSettings(settings, role) {
  if (!settings) return settings;
  const igToken = (settings.instagramAccessToken || '').trim();
  const flags = {
    instagramConnected: !!(igToken || settings.wazzupApiKey),
    // Meta Page Access Token doim uzun (EAA...), Wazzup kaliti qat'iy 32 belgi
    instagramDirectConnected: !!(igToken.length > 32 && (settings.instagramPageId || '').trim()),
    telegramConnected: !!settings.telegramSessionString
  };
  if (role === 'admin') {
    const out = { ...settings, ...flags };
    for (const f of SECRET_SETTINGS_FIELDS) {
      out['has_' + f] = !!settings[f];
      delete out[f];
    }
    return out;
  }
  const out = { ...flags };
  for (const f of PUBLIC_SETTINGS_FIELDS) if (f in settings) out[f] = settings[f];
  return out;
}

// ── KARTOCHKA KO'RINISHI (kanban kartasida qaysi maydonlar) ──
const cardConfig = require('../config/cardConfig');

router.get('/card-config', async (req, res, next) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({ config: cardConfig.oqi(settings && settings.cardConfig), katalog: cardConfig.katalog(), groups: cardConfig.guruhlar() });
  } catch (error) { next(error) }
});

router.patch('/card-config', requireRole('admin'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const cfg = cardConfig.yoz(req.body && req.body.config ? req.body.config : req.body);
    const raw = JSON.stringify(cfg);
    await prisma.companySettings.upsert({ where: { tenantId }, update: { cardConfig: raw }, create: { tenantId, cardConfig: raw } });
    res.json({ message: 'Saqlandi', config: cfg });
  } catch (error) { next(error) }
});

router.get('/company', async (req, res, next) => {
  try {
    res.json(toSafeSettings(await getCompanySettings(req.user.tenantId), req.user.role))
  } catch (error) { next(error) }
})

// ── LID SIGNALLARI: taymer chegaralari va "Ko'tarmadi" limiti ─────
router.get('/deal-signals', async (req, res, next) => {
  try {
    const dealSignals = require('../services/dealSignals');
    if (!dealSignals.enabled()) return res.status(404).json({ message: "Bu tarifda lid signallari yo'q" });
    res.json({ config: await dealSignals.getConfig(req.user.tenantId) });
  } catch (error) { next(error) }
});

router.patch('/deal-signals', requireRole('admin'), async (req, res, next) => {
  try {
    const dealSignals = require('../services/dealSignals');
    if (!dealSignals.enabled()) return res.status(404).json({ message: "Bu tarifda lid signallari yo'q" });
    const r = require('../config/dealSignals').tekshir(req.body && req.body.config ? req.body.config : req.body);
    if (r.error) return res.status(400).json({ message: r.error });
    const raw = JSON.stringify(r.config);
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: { dealSignalsConfig: raw }, create: { tenantId: req.user.tenantId, dealSignalsConfig: raw } });
    res.json({ message: 'Saqlandi', config: r.config });
  } catch (error) { next(error) }
});

// ── SAYT FORMASI (src/services/siteForm.js) ───────────────────────
// Saytga qo'yiladigan ochiq manzil, ruxsat etilgan domenlar va
// oxirgi tushgan ariza. Faqat admin; integratsiya tarifda bo'lmasa 404.
function siteFormAvailable(res) {
  if (require('../config/edition').hasIntegration('website')) return true;
  res.status(404).json({ message: "Bu tarifda sayt formasi integratsiyasi yo'q" });
  return false;
}

async function siteFormStatus(tenantId, cfg) {
  const where = { tenantId, details: { startsWith: 'Universal Webhook (website)' } };
  const [count, last, lastError] = await Promise.all([
    prisma.activityLog.count({ where }),
    prisma.activityLog.findFirst({ where, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    require('../services/siteForm').lastReject(tenantId)
  ]);
  return {
    key: cfg.key,
    path: '/api/webhook/site/' + cfg.key,
    domains: cfg.domains,
    received: count,
    lastAt: last ? last.createdAt : null,
    // Oxirgi rad etilgan ariza — faqat oxirgi qabul qilingandan keyingisi
    lastError: lastError && (!last || new Date(lastError.at) > last.createdAt) ? lastError : null
  };
}

router.get('/site-form', requireRole('admin'), async (req, res, next) => {
  try {
    if (!siteFormAvailable(res)) return;
    const siteForm = require('../services/siteForm');
    res.json(await siteFormStatus(req.user.tenantId, await siteForm.getConfig(req.user.tenantId)));
  } catch (error) { next(error) }
});

router.patch('/site-form', requireRole('admin'), async (req, res, next) => {
  try {
    if (!siteFormAvailable(res)) return;
    const siteForm = require('../services/siteForm');
    let cfg;
    try { cfg = await siteForm.saveDomains(req.user.tenantId, req.body ? req.body.domains : ''); }
    catch (e) { if (e instanceof siteForm.SiteFormError) return res.status(400).json({ message: e.message }); throw e; }
    res.json(await siteFormStatus(req.user.tenantId, cfg));
  } catch (error) { next(error) }
});

// Kalit sizib chiqsa (spam) — yangisi; eski manzil darhol ishlamay qoladi
router.post('/site-form/rotate', requireRole('admin'), async (req, res, next) => {
  try {
    if (!siteFormAvailable(res)) return;
    const cfg = await require('../services/siteForm').rotateKey(req.user.tenantId);
    const { logAudit } = require('../middleware/auditLog');
    logAudit('SITE_FORM_KEY_ROTATED', 'Sayt formasi kaliti yangilandi', req.userId, req.user.email, req.ip);
    res.json(await siteFormStatus(req.user.tenantId, cfg));
  } catch (error) { next(error) }
});

// ── VALYUTA KURSI (Markaziy bank) ─────────────────────────────────
// GET — joriy holat (asosiy valyuta, bugungi kurslar, oxirgi yangilanish).
router.get('/currency', async (req, res, next) => {
  try {
    const currency = require('../services/currency');
    const [status, ctx] = await Promise.all([currency.status(), currency.context(req.user.tenantId)]);
    res.json({ ...status, currency: ctx.currency, symbol: ctx.symbol });
  } catch (error) { next(error) }
});

// POST — kursni hozir yangilash (admin). Markaziy bank ishlamasa eski kurs qoladi.
router.post('/currency/refresh', requireRole('admin'), async (req, res, next) => {
  try {
    const currency = require('../services/currency');
    if (!currency.enabled()) return res.status(404).json({ message: "Bu tarifda valyuta kursi yo'q" });
    const rows = await currency.refreshToday();
    const status = await currency.status();
    if (!rows.length) return res.status(502).json({ message: "Markaziy bank javob bermadi — oxirgi ma'lum kurs ishlatilmoqda", ...status });
    res.json({ message: 'Kurs yangilandi', ...status });
  } catch (error) { next(error) }
});

router.patch('/company', requireRole('admin'), async (req, res, next) => {
  try {
    const { companyName, currency, logoUrl, mandatoryFields, leadAssignMode } = req.body
    // Kirim tekshiruvi (ilgari string bo'lmagan qiymat Prisma 500 berardi,
    // 1 MB nom qabul qilinardi, logoUrl istalgan satr edi)
    if (companyName !== undefined && (typeof companyName !== 'string' || !companyName.trim() || companyName.length > 120)) {
      return res.status(400).json({ message: "Kompaniya nomi 1–120 belgi bo'lishi kerak" })
    }
    if (logoUrl !== undefined && logoUrl !== null && logoUrl !== '' &&
        (typeof logoUrl !== 'string' || logoUrl.length > 500 || !/^(\/uploads\/|https:\/\/)/.test(logoUrl))) {
      return res.status(400).json({ message: "Logo manzili noto'g'ri" })
    }
    if (mandatoryFields !== undefined && (typeof mandatoryFields !== 'string' || mandatoryFields.length > 2000)) {
      return res.status(400).json({ message: "Majburiy maydonlar ro'yxati noto'g'ri" })
    }
    // Valyuta faqat qo'llab-quvvatlanadiganlardan biri (UZS, USD, EUR)
    if (currency !== undefined && !require('../services/currency').isSupported(currency)) {
      return res.status(400).json({ message: "Valyuta noto'g'ri (UZS, USD yoki EUR)" })
    }
    const leadAssign = require('../services/leadAssign')
    if (leadAssignMode !== undefined && !leadAssign.MODES.includes(String(leadAssignMode))) {
      return res.status(400).json({ message: "Lead taqsimlash rejimi noto'g'ri" })
    }
    const existing = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } })

    if (!existing) {
      await prisma.companySettings.create({
        data: {
          tenantId: req.user.tenantId,
          companyName: (companyName && companyName.trim()) || 'Selo CRM',
          currency: currency || 'UZS',
          logoUrl: logoUrl ? logoUrl : null,
          mandatoryFields: mandatoryFields || '',
          leadAssignMode: leadAssignMode ? String(leadAssignMode) : 'none'
        }
      })
    } else {
      const data = {}
      if (companyName !== undefined) data.companyName = companyName.trim()
      if (currency !== undefined) data.currency = currency
      if (logoUrl !== undefined) data.logoUrl = logoUrl || null
      if (mandatoryFields !== undefined) data.mandatoryFields = mandatoryFields
      if (leadAssignMode !== undefined) data.leadAssignMode = String(leadAssignMode)
      await prisma.companySettings.update({
        where: { id: existing.id },
        data
      })
    }
    res.json(toSafeSettings(await getCompanySettings(req.user.tenantId), req.user.role))
  } catch (error) { next(error) }
})

// ── KORXONA LOGOSI (audit S-07) ──
// Rasm base64 bilan keladi (kanban biriktirmalari bilan bir xil uslub):
// faqat png/jpg/webp (svg — XSS xavfi, qabul qilinmaydi), 2 MB gacha,
// mazmuni kengaytmaga mos (fileSniff). Fayl /uploads/branding/ ichida,
// nomi taxmin qilib bo'lmaydigan UUID. Eski logo fayli o'chiriladi.
const LOGO_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp']
const LOGO_MAX_BYTES = 2 * 1024 * 1024
function brandingDir() {
  const path = require('path'), fs = require('fs')
  const dir = path.join(require('../config/persistentDir').UPLOADS_DIR, 'branding')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}
function eskiLogoniOchir(logoUrl) {
  try {
    if (!logoUrl || !logoUrl.startsWith('/uploads/branding/')) return
    const path = require('path'), fs = require('fs')
    const f = path.join(brandingDir(), path.basename(logoUrl))
    if (fs.existsSync(f)) fs.unlinkSync(f)
  } catch (e) { /* fayl yo'q bo'lsa ham davom */ }
}

router.post('/company/logo', requireRole('admin'), async (req, res, next) => {
  try {
    const { fileName, fileData } = req.body || {}
    if (!fileName || typeof fileData !== 'string') return res.status(400).json({ message: 'Rasm fayli tanlanmagan' })
    const path = require('path'), fs = require('fs')
    const ext = path.extname(String(fileName)).toLowerCase()
    if (!LOGO_EXTENSIONS.includes(ext)) return res.status(400).json({ message: 'Logo PNG, JPG yoki WEBP bo\'lishi kerak' })
    const buffer = Buffer.from(fileData.replace(/^data:[^;]+;base64,/, ''), 'base64')
    if (!buffer.length) return res.status(400).json({ message: 'Fayl bo\'sh' })
    if (buffer.length > LOGO_MAX_BYTES) return res.status(400).json({ message: 'Logo 2 MB dan katta' })
    if (!require('../utils/fileSniff').matchesExtension(buffer, ext)) {
      return res.status(400).json({ message: 'Fayl mazmuni rasm emas' })
    }
    const safeName = `logo_${req.user.tenantId}_${crypto.randomUUID()}${ext === '.jpeg' ? '.jpg' : ext}`
    fs.writeFileSync(path.join(brandingDir(), safeName), buffer)
    const logoUrl = `/uploads/branding/${safeName}`

    const existing = await prisma.companySettings.findUnique({ where: { tenantId: req.user.tenantId }, select: { logoUrl: true } })
    if (existing) eskiLogoniOchir(existing.logoUrl)
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: { logoUrl }, create: { tenantId: req.user.tenantId, logoUrl } })
    logAudit('COMPANY_LOGO_CHANGED', safeName, req.userId, req.user.email, req.ip)
    res.json({ message: 'Logo saqlandi', logoUrl })
  } catch (error) { next(error) }
})

router.delete('/company/logo', requireRole('admin'), async (req, res, next) => {
  try {
    const existing = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } })
    if (existing && existing.logoUrl) {
      eskiLogoniOchir(existing.logoUrl)
      await prisma.companySettings.update({ where: { id: existing.id }, data: { logoUrl: null } })
    }
    res.json({ message: 'Logo olib tashlandi' })
  } catch (error) { next(error) }
})

router.get('/onboarding-status', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId
    const settings = await getCompanySettings(tenantId)

    const [usersCount, dealsCount] = await Promise.all([
      prisma.user.count({ where: { tenantId, isActive: true } }),
      prisma.deal.count({ where: { tenantId } })
    ])

    const hasIntegration = !!(
      settings.wazzupApiKey || settings.instagramAccessToken ||
      (settings.moizvonkiSubdomain && settings.moizvonkiApiKey) ||
      process.env.TELEGRAM_BOT_TOKEN
    )

    const steps = [
      { key: 'company', label: "Kompaniya nomi va valyutasini sozlang", done: !!(settings.companyName && settings.companyName !== 'Selo CRM'), link: '/settings#company' },
      { key: 'team', label: "Kamida bitta xodim qo'shing", done: usersCount > 1, link: '/settings#users' },
      { key: 'integration', label: "Bitta aloqa kanalini ulang (Instagram/Telegram/qo'ng'iroq)", done: hasIntegration, link: '/integrations' },
      { key: 'deal', label: "Birinchi sdelkangizni yarating", done: dealsCount > 0, link: '/deals' }
    ]

    const allDone = steps.every(s => s.done)
    res.json({ steps, dismissed: !!settings.onboardingDismissed, visible: !settings.onboardingDismissed && !allDone })
  } catch (error) { next(error) }
})

router.patch('/onboarding-dismiss', requireRole('admin'), async (req, res, next) => {
  try {
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: { onboardingDismissed: true }, create: { tenantId: req.user.tenantId, onboardingDismissed: true } })
    res.json({ success: true })
  } catch (error) { next(error) }
})

// ── TAHLIL (DASHBOARD) JOYLASHUVI — har bir kompaniya o'ziga moslab
// sozlaydi: qaysi kartochka/bo'lim ko'rinsin, qanday tartibda, qancha
// katta. GET — amaldagi joylashuv (shaxsiy bo'lsa u, aks holda standart).
// Ikki daraja: kompaniya standarti (admin) va xodimning SHAXSIY joylashuvi
// (har kim o'zinikini) — services/dashboardLayout.js.
const dashLayout = require('../services/dashboardLayout')
router.get('/dashboard-layout', async (req, res, next) => {
  try {
    const [settings, me] = await Promise.all([
      prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId }, select: { dashboardLayout: true } }),
      prisma.user.findFirst({ where: { id: req.user.id, tenantId: req.user.tenantId }, select: { dashboardLayout: true } })
    ])
    const company = dashLayout.parse(settings?.dashboardLayout)
    const personal = dashLayout.parse(me?.dashboardLayout)
    const eff = dashLayout.effective(company, personal)
    res.json({ widgets: eff.widgets, source: eff.source, company: company || {}, hasPersonal: !!personal, canEditCompany: req.user.role === 'admin' })
  } catch (error) { next(error) }
})

// PATCH { widgets, scope: 'personal' | 'company' } — shaxsiy hamma uchun,
// kompaniya standarti faqat admin uchun.
router.patch('/dashboard-layout', async (req, res, next) => {
  try {
    const { widgets } = req.body || {}
    const scope = req.body && req.body.scope === 'company' ? 'company' : 'personal'
    if (!widgets || typeof widgets !== 'object' || Array.isArray(widgets)) {
      return res.status(400).json({ message: "Noto'g'ri format" })
    }
    const clean = dashLayout.sanitize(widgets)
    const json = JSON.stringify(clean)
    if (json.length > 20000) return res.status(400).json({ message: 'Sozlama juda katta' })
    if (scope === 'company') {
      if (req.user.role !== 'admin') return res.status(403).json({ message: 'Kompaniya standartini faqat administrator o\'zgartiradi' })
      await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: { dashboardLayout: json }, create: { tenantId: req.user.tenantId, dashboardLayout: json } })
      // Admin standartni saqlasa — o'zi ham aynan shuni ko'radi (shaxsiysi olib tashlanadi)
      await prisma.user.updateMany({ where: { id: req.user.id, tenantId: req.user.tenantId }, data: { dashboardLayout: null } })
    } else {
      await prisma.user.updateMany({ where: { id: req.user.id, tenantId: req.user.tenantId }, data: { dashboardLayout: json } })
    }
    res.json({ success: true, scope, widgets: clean })
  } catch (error) {
    console.error('[Settings Dashboard Layout PATCH Error]:', error);
    sendServerError(res, error, 'Saqlashda ichki xatolik yuz berdi');
  }
})

// DELETE — shaxsiy joylashuvni o'chirish ("Kompaniya standartiga qaytarish")
router.delete('/dashboard-layout', async (req, res, next) => {
  try {
    await prisma.user.updateMany({ where: { id: req.user.id, tenantId: req.user.tenantId }, data: { dashboardLayout: null } })
    res.json({ success: true })
  } catch (error) { next(error) }
})

// ── PROFILE ──
router.get('/profile', async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } })
    if (!user) return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })
    res.json({ id: user.id, email: user.email, fullName: user.fullName, role: user.role })
  } catch (error) { next(error) }
})

router.patch('/profile', async (req, res, next) => {
  try {
    const { fullName, email, currentPassword, newPassword } = req.body
    const user = await prisma.user.findUnique({ where: { id: req.userId } })
    if (!user) return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })

    const data = {}
    if (typeof fullName === 'string' && cleanFullName(fullName)) data.fullName = cleanFullName(fullName)
    if (typeof email === 'string' && email.trim() && email !== user.email) {
      // SECURITY: email = login. Uni almashtirish ham joriy parolni talab qiladi
      // (ochiq qolgan sessiyadan akkauntni "o'g'irlab" qo'yishning oldini oladi).
      if (!currentPassword || !(await bcrypt.compare(String(currentPassword), user.password))) {
        return res.status(400).json({ message: "Emailni o'zgartirish uchun joriy parolni kiriting" })
      }
      const exists = await prisma.user.findUnique({ where: { email: email.trim() } })
      if (exists) return res.status(400).json({ message: 'Bu email allaqachon band' })
      data.email = email.trim()
    }
    if (newPassword) {
      if (!currentPassword) return res.status(400).json({ message: 'Joriy parolni kiriting' })
      const ok = await bcrypt.compare(currentPassword, user.password)
      if (!ok) return res.status(400).json({ message: "Joriy parol noto'g'ri" })
      // SECURITY: markazlashtirilgan parol kuchlilik tekshiruvi
      const pwErr = validatePassword(newPassword);
      if (pwErr) return res.status(400).json({ message: pwErr });
      // SECURITY: bcrypt salt round 12 (auth.js bilan bir xil)
      data.password = await bcrypt.hash(newPassword, 12)
      data.mustChangePassword = false
    }
    if (Object.keys(data).length === 0) return res.status(400).json({ message: "Hech narsa o'zgartirilmadi" })

    const updated = await prisma.user.update({ where: { id: req.userId }, data })
    req.session.passwordHash = updated.password
    // BUG FIX: ilgari sessiya foydalanuvchisi tenantId/allowedSections'siz
    // QAYTA yozilardi — keyingi sahifalar getCompanySettings(undefined) bilan
    // 1-tenantga tushib qolardi. Endi mavjud ma'lumot saqlanib, faqat
    // o'zgargan maydonlar yangilanadi.
    req.session.user = { ...(req.session.user || {}), id: updated.id, email: updated.email, fullName: updated.fullName, role: updated.role, tenantId: updated.tenantId }
    res.json({ message: 'Profil yangilandi', user: { id: updated.id, email: updated.email, fullName: updated.fullName, role: updated.role } })
  } catch (error) { next(error) }
})

// ── USERS (admin) — har doim faqat o'z tashkilotidagi (tenantId) xodimlar ──
router.get('/users', async (req, res, next) => {
  try {
    const isAdmin = req.user?.role === 'admin'
    const select = isAdmin
      ? { id: true, email: true, fullName: true, phone: true, role: true, isActive: true, createdAt: true }
      : { id: true, fullName: true, role: true }
    let users = []
    try {
      users = await prisma.user.findMany({ where: { isActive: true, tenantId: req.user.tenantId }, select, orderBy: { id: 'asc' } })
    } catch (dbErr) {
      users = await prisma.user.findMany({ where: { tenantId: req.user.tenantId }, select: { id: true, fullName: true, role: true } })
    }
    res.json(users)
  } catch (error) {
    console.error('[Settings Users Fallback]:', error);
    res.json([]);
  }
})

// ── SECURITY: xodimlarni boshqarish qoidalari ──
const VALID_ROLES = ['admin', 'manager', 'operator'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanFullName(v) {
  // Ism HTML'ga ko'p joyda tushadi — teg belgilari qabul qilinmaydi.
  return String(v == null ? '' : v).replace(/[<>"'`]/g, '').trim().slice(0, 100);
}
// Kompaniyada kamida bitta faol admin qolishi shart; platforma egasi
// akkauntini faqat platforma egasining o'zi o'zgartiradi (aks holda
// istalgan admin uning parolini almashtirib, zaxiralar endpoint'iga
// kirib olardi).
async function guardAdminChange(req, target, { willBeAdmin, willBeActive, deleting }) {
  if (target.isPlatformOwner && !req.user.isPlatformOwner) {
    return "Platforma egasi akkauntini o'zgartirib bo'lmaydi";
  }
  if (target.id === req.userId && (deleting || !willBeAdmin || !willBeActive)) {
    return "O'zingizning rolingiz yoki holatingizni o'zgartira olmaysiz";
  }
  const losesAdmin = target.role === 'admin' && target.isActive && (deleting || !willBeAdmin || !willBeActive);
  if (losesAdmin) {
    const others = await prisma.user.count({
      where: { tenantId: req.user.tenantId, role: 'admin', isActive: true, id: { not: target.id } }
    });
    if (others === 0) return 'Kompaniyada kamida bitta faol administrator qolishi kerak';
  }
  return null;
}

router.post('/users', async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Faqat admin uchun' })
    let { fullName, email, phone, password, role, isActive } = req.body
    email = email ? String(email).trim() : ''
    if (role !== undefined && !VALID_ROLES.includes(role)) {
      return res.status(400).json({ message: "Rol noto'g'ri" })
    }

    if (password) {
      // SECURITY: markazlashtirilgan parol kuchlilik tekshiruvi
      const pwErr = validatePassword(password);
      if (pwErr) return res.status(400).json({ message: pwErr });
    } else {
      // Parol kiritilmagan — admin "oson sozlash" uchun bo'sh qoldirgan,
      // xavfsiz tasodifiy parol avtomatik yaratiladi (kerak bo'lsa admin
      // keyinroq tahrirlash orqali almashtirishi mumkin).
      password = generateStrongPassword()
    }

    if (!email) {
      email = generatePlaceholderEmail()
    } else {
      email = email.toLowerCase()
      if (!EMAIL_RE.test(email) || email.length > 254) return res.status(400).json({ message: "Email formati noto'g'ri" })
      const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })
      if (existing) return res.status(400).json({ message: "Bu email band" })
    }

    const hashedPassword = await bcrypt.hash(password, 12)
    const user = await prisma.user.create({
      data: {
        fullName: cleanFullName(fullName) || null,
        email,
        phone: phone ? String(phone).trim() || null : null,
        password: hashedPassword,
        role: role || 'manager',
        isActive: isActive !== false,
        tenantId: req.user.tenantId
      }
    })
    res.json({ message: "Foydalanuvchi qo'shildi", id: user.id })
  } catch (error) { next(error) }
})

router.patch('/users/:id', async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Faqat admin uchun' })
    const targetId = Number(req.params.id)
    const target = await prisma.user.findFirst({ where: { id: targetId, tenantId: req.user.tenantId } })
    if (!target) return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })

    const { fullName, email, phone, password, role, isActive, moizvonkiAccount } = req.body

    if (role !== undefined && role !== null && role !== '' && !VALID_ROLES.includes(role)) {
      return res.status(400).json({ message: "Rol noto'g'ri" })
    }
    const nextRole = (role && VALID_ROLES.includes(role)) ? role : target.role
    const nextActive = isActive !== undefined ? (isActive === true || isActive === 'true') : target.isActive
    const guardErr = await guardAdminChange(req, target, { willBeAdmin: nextRole === 'admin', willBeActive: nextActive })
    if (guardErr) return res.status(400).json({ message: guardErr })

    const data = {}
    if (fullName !== undefined) data.fullName = cleanFullName(fullName)
    if (phone !== undefined) data.phone = String(phone).trim() || null
    if (moizvonkiAccount !== undefined) data.moizvonkiAccount = String(moizvonkiAccount).trim() || null
    // Bo'sh email = "o'zgarmagan" (ilgari haqiqiy login-email jimgina
    // xodim-...@noemail.selo.internal ga almashib, xodim kira olmay qolardi).
    if (email !== undefined && String(email).trim()) {
      const trimmedEmail = String(email).trim().toLowerCase()
      if (!EMAIL_RE.test(trimmedEmail) || trimmedEmail.length > 254) return res.status(400).json({ message: "Email formati noto'g'ri" })
      const existing = await prisma.user.findFirst({ where: { email: { equals: trimmedEmail, mode: 'insensitive' }, id: { not: targetId } } })
      if (existing) return res.status(400).json({ message: "Bu email band" })
      data.email = trimmedEmail
    }
    if (password) {
      // SECURITY: markazlashtirilgan parol kuchlilik tekshiruvi
      const pwErr = validatePassword(password);
      if (pwErr) return res.status(400).json({ message: pwErr });
      // SECURITY: bcrypt salt round 12 (barcha joyda bir xil)
      data.password = await bcrypt.hash(password, 12)
    }
    if (role && ['admin', 'manager', 'operator'].includes(role)) data.role = role
    if (isActive !== undefined) data.isActive = isActive === true || isActive === 'true'

    const user = await prisma.user.update({
      where: { id: targetId },
      data,
      select: { id: true, email: true, fullName: true, role: true, isActive: true, moizvonkiAccount: true }
    })
    // Bloklangan, roli yoki paroli o'zgargan xodimning jonli ulanishlari yopiladi
    if (data.isActive === false || data.password || data.role) {
      const closeSockets = req.app.get('closeSockets');
      if (closeSockets) closeSockets({ userId: targetId });
    }
    res.json(user)
  } catch (error) { next(error) }
})

router.delete('/users/:id', async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Faqat admin uchun' })
    const id = Number(req.params.id)
    if (id === req.userId) return res.status(400).json({ message: "O'zingizni o'chira olmaysiz" })
    const target = await prisma.user.findFirst({ where: { id, tenantId: req.user.tenantId } })
    if (!target) return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })
    const guardErr = await guardAdminChange(req, target, { deleting: true })
    if (guardErr) return res.status(400).json({ message: guardErr })
    // Bog'liq yozuvlarni tozalash (FK violation oldini olish). Plan.creatorId va
    // TaskComment.userId MAJBURIY FK (Restrict) — ilgari reja yaratgan yoki
    // Trello kartasiga izoh yozgan xodimni o'chirish P2003 bilan 500 berardi.
    await prisma.$transaction(async (tx) => {
      await tx.managerSalary.deleteMany({ where: { managerId: id } })
      await tx.managerFine.deleteMany({ where: { managerId: id } })
      await tx.deal.updateMany({ where: { managerId: id }, data: { managerId: null } })
      await tx.deal.updateMany({ where: { ownerId: id }, data: { ownerId: null } })
      await tx.task.updateMany({ where: { assignedToId: id }, data: { assignedToId: null } })
      await tx.task.updateMany({ where: { createdById: id }, data: { createdById: null } })
      await tx.client.updateMany({ where: { ownerId: id }, data: { ownerId: null } })
      await tx.callLog.updateMany({ where: { managerId: id }, data: { managerId: null } })
      // Rejalar o'chirilmaydi — o'chirayotgan adminga o'tadi; izohlar muallifsiz qolmasin → o'chiradi
      await tx.plan.updateMany({ where: { creatorId: id }, data: { creatorId: req.userId } })
      await tx.taskComment.deleteMany({ where: { userId: id } })
      await tx.user.delete({ where: { id } })
    })
    const closeSockets = req.app.get('closeSockets');
    if (closeSockets) closeSockets({ userId: id });
    res.json({ message: "Foydalanuvchi o'chirildi" })
  } catch (error) {
    if (error.code === 'P2025') return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })
    if (error.code === 'P2003') return res.status(409).json({ message: "Xodimga bog'liq yozuvlar bor — o'chirish o'rniga bloklang (Status: Bloklangan)" })
    next(error)
  }
})

// ═══════════════════════════════════════════════════════════════
// RUXSATLAR — bo'lim + bo'lim ichidagi amallar
// ═══════════════════════════════════════════════════════════════
const permCatalog = require('../config/permissions');

// Katalog: shu TARIFda qanday bo'lim va amallarni berish mumkin.
// Sozlamalar sahifasi shu ro'yxatdan chiziladi — tarifda yo'q modul
// umuman ko'rinmaydi.
router.get('/permissions-catalog', requireRole('admin'), (req, res) => {
  res.json({
    modules: permCatalog.catalog(),
    grantableSections: permCatalog.grantableSections()
  });
});

// ── SDELKA FORMASI: "MA'LUMOT SOZLASH" ────────────────────────────
// Korxona "Yangi sdelka" oynasida qaysi maydonlar chiqishini o'zi
// tanlaydi. Katalog serverdan beriladi — brauzerdagi ro'yxat bilan
// serverdagi tekshiruv hech qachon ayri tushib qolmasligi uchun.
const dealFields = require('../config/dealFields');

router.get('/deal-form', async (req, res, next) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({
      catalog: dealFields.katalog(),
      fieldTypes: dealFields.MAYDON_TURLARI,
      config: dealFields.oqi(settings && settings.dealFormConfig),
      // Majburiy deb belgilangan maydonlar — "Ma'lumot sozlash" oynasidagi
      // "Majburiy" tugmalari shu ro'yxatdan yoqilgan holatda chiqadi.
      mandatory: (settings && settings.mandatoryFields)
        ? settings.mandatoryFields.split(',').map(s => s.trim()).filter(Boolean)
        : [],
      customized: !!(settings && settings.dealFormConfig)
    });
  } catch (error) { next(error) }
});

router.patch('/deal-form', requireRole('admin'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    // yoz() notanish kalitlarni tashlab yuboradi va qulflangan maydonlarni
    // majburan yoqadi — ya'ni buzilgan yoki qo'lda yasalgan so'rov formani
    // ishlamaydigan holga keltira olmaydi.
    const body = { ...(req.body || {}) };
    // Lead-formadan maydonlar sozlama oynasi ochiq turganda ham yaratilishi
    // mumkin (src/services/leadFields.js). Eski oynadan saqlash ularni va
    // savollar ro'yxatini o'chirib yubormasin: admin aniq o'chirgan maydon
    // (removedCustom) dan boshqa lead-maydonlar va bazadagi savollar saqlanib qoladi.
    const oldRow = await prisma.companySettings.findFirst({ where: { tenantId }, select: { dealFormConfig: true } });
    const old = dealFields.oqi(oldRow && oldRow.dealFormConfig);
    const removed = new Set(Array.isArray(body.removedCustom) ? body.removedCustom.map(String) : []);
    const bodyCustom = Array.isArray(body.custom) ? body.custom : [];
    const bodyKeys = new Set(bodyCustom.map(m => m && m.key));
    const kept = old.custom.filter(m => m.from === 'lead' && !bodyKeys.has(m.key) && !removed.has(m.key));
    if (kept.length) {
      body.custom = [...bodyCustom, ...kept];
      if (body.layout && body.layout.fields && typeof body.layout.fields === 'object') {
        for (const m of kept) {
          const g = old.layout.groups.find(x => (old.layout.fields[x] || []).includes(m.key)) || 'client';
          if (Array.isArray(body.layout.fields[g])) body.layout.fields[g] = [...body.layout.fields[g], m.key];
        }
      }
    }
    const bodyLeads = body.leads && typeof body.leads === 'object' ? body.leads : {};
    body.leads = {
      auto: typeof bodyLeads.auto === 'boolean' ? bodyLeads.auto : old.leads.auto,
      map: { ...old.leads.map, ...(bodyLeads.map && typeof bodyLeads.map === 'object' ? bodyLeads.map : {}) }
    };
    const cfg = dealFields.yoz(body);
    const raw = JSON.stringify(cfg);
    const data = { dealFormConfig: raw };
    // "Majburiy" tugmalari — faqat katalogdagi haqiqiy maydon kalitlari
    // saqlanadi (notanish qiymat sdelka yaratishni buzmasligi uchun).
    if (Array.isArray(req.body.mandatory)) {
      const known = new Set(dealFields.barchaKalitlar());
      const list = [...new Set(req.body.mandatory.map(s => String(s).trim()).filter(k => known.has(k)))];
      data.mandatoryFields = list.join(',');
    }
    await prisma.companySettings.upsert({ where: { tenantId }, update: data, create: { tenantId, ...data } })
    res.json({ message: 'Saqlandi', config: cfg });
  } catch (error) { next(error) }
});

// ── OMBOR KO'RINISHI SOZLAMASI ────────────────────────────────────
// Har bir korxona ombor ko'rinishini o'z biznesiga moslaydi (variant
// o'lchovi, birlik, "kam qolgan" chegarasi). Faqat ko'rinish — zaxira
// mantig'iga tegilmaydi.
const warehouseConfig = require('../config/warehouseConfig');

router.get('/warehouse-config', async (req, res, next) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({
      config: warehouseConfig.oqi(settings && settings.warehouseConfig),
      presets: warehouseConfig.PRESETS,
      units: warehouseConfig.UNITS
    });
  } catch (error) { next(error) }
});

// Rejim almashtirilganda eski variant qiymatlari bazada qoladi. Variantsiz
// rejimga (Oziq-ovqat / Umumiy) o'tishda ular BIRLASHTIRILISHI shart —
// aks holda "qora" qatoridagi qoldiq sotuvda ko'rinmay qoladi. Shuning
// uchun mijoz `mergeVariants: true` yubormaguncha 409 (+ nima birlashishi)
// qaytadi. Variantli rejimlar orasida (Rang → Model) birlashtirish ixtiyoriy.
router.patch('/warehouse-config', requireRole('admin'), requireModule('warehouse'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const cfg = warehouseConfig.yoz(req.body);
    const raw = JSON.stringify(cfg);
    const wv = require('../services/warehouseVariants');
    const merge = req.body && req.body.mergeVariants === true;
    if (!cfg.variantEnabled && !merge) {
      const sum = await wv.summary(tenantId);
      if (sum.rowCount > 0) {
        return res.status(409).json({ needMerge: true, summary: sum,
          message: `${sum.productCount} ta mahsulotda variantlar bor — variantsiz rejimga o'tish uchun ular bitta qoldiqqa birlashtiriladi` });
      }
    }
    const out = await prisma.$transaction(async (tx) => {
      await tx.companySettings.upsert({ where: { tenantId }, update: { warehouseConfig: raw }, create: { tenantId, warehouseConfig: raw } });
      return merge ? wv.mergeVariants(tx, tenantId, req.user.fullName || req.user.email) : { merged: 0 };
    }, { timeout: 60000 });
    if (out.merged) logAudit('WAREHOUSE_VARIANTS_MERGED', `${out.merged} ta variant qatori birlashtirildi`, req.userId, req.user.email, req.ip);
    res.json({ message: 'Saqlandi', config: cfg, merged: out.merged });
  } catch (error) { next(error) }
});

// ── XARAJAT KATEGORIYALARI (har kompaniya o'zi sozlaydi) ──────────
const expenseCategories = require('../config/expenseCategories');

router.get('/expense-categories', async (req, res, next) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({ categories: expenseCategories.oqi(settings && settings.expenseCategories) });
  } catch (error) { next(error) }
});

router.patch('/expense-categories', requireRole('admin'), requireModule('expenses'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const list = expenseCategories.yoz(req.body && req.body.categories);
    const raw = JSON.stringify(list);
    await prisma.companySettings.upsert({ where: { tenantId }, update: { expenseCategories: raw }, create: { tenantId, expenseCategories: raw } })
    res.json({ message: 'Saqlandi', categories: list });
  } catch (error) { next(error) }
});

// ── OYLIK/KPI SOZLAMASI (stavka + komponent nomlari) ─────────────
const kpiConfig = require('../config/kpiConfig');

router.get('/kpi-config', async (req, res, next) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({ config: kpiConfig.oqi(settings && settings.kpiConfig) });
  } catch (error) { next(error) }
});

router.patch('/kpi-config', requireRole('admin'), requireModule('kpi'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const cfg = kpiConfig.yoz(req.body && req.body.config ? req.body.config : req.body);
    const raw = JSON.stringify(cfg);
    await prisma.companySettings.upsert({ where: { tenantId }, update: { kpiConfig: raw }, create: { tenantId, kpiConfig: raw } })
    res.json({ message: 'Saqlandi', config: cfg });
  } catch (error) { next(error) }
});

// Xodimlarning hozirgi ruxsatlari (admin ko'radi).
router.get('/permissions', requireRole('admin'), async (req, res, next) => {
  try {
    const { parseAccess } = require('../middleware/auth');
    const users = await prisma.user.findMany({
      where: { tenantId: req.user.tenantId, role: { in: ['manager', 'operator'] } },
      select: { id: true, fullName: true, email: true, role: true, isActive: true, allowedSections: true },
      orderBy: { id: 'asc' }
    });
    res.json(users.map(u => {
      const a = parseAccess(u);
      return {
        id: u.id, fullName: u.fullName, email: u.email, role: u.role, isActive: u.isActive,
        sections: a.sections, actions: a.actions,
        // Cheklov hali bir marta ham saqlanmagan bo'lsa, manager to'liq
        // kirishga ega — buni interfeys ko'rsatishi kerak.
        cheklanmagan: !a.belgilangan && u.role !== 'operator'
      };
    }));
  } catch (error) { next(error) }
});

// Saqlash. Kelgan ma'lumot faqat katalogdagi kalitlar bilan cheklanadi —
// so'rovga qo'lda qo'shilgan begona kalit (masalan "settings.edit") saqlanmaydi.
router.patch('/permissions', async (req, res, next) => {
  try {
    if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Faqat admin uchun' })
    const { users } = req.body
    if (!users || typeof users !== 'object') return res.status(400).json({ message: "Noto'g'ri so'rov" })

    const ruxsatBolimlar = new Set(permCatalog.grantableSections());
    const ruxsatAmallar = new Set(permCatalog.allActionKeys());

    const userIds = Object.keys(users).map(Number).filter(Number.isFinite)
    if (!userIds.length) return res.json({ message: "O'zgarish yo'q" })

    // Faqat SHU korxonaning admin bo'lmagan xodimlari o'zgartiriladi —
    // admin o'zining yoki boshqa adminning huquqini kesib qo'ymasin.
    const targets = await prisma.user.findMany({
      where: { id: { in: userIds }, tenantId: req.user.tenantId, role: { in: ['manager', 'operator'] } },
      select: { id: true }
    })
    const validIds = new Set(targets.map(t => t.id))

    await prisma.$transaction(
      userIds.filter(id => validIds.has(id)).map(id => {
        const kirim = users[id] || {};
        const sections = (Array.isArray(kirim.sections) ? kirim.sections : []).filter(x => ruxsatBolimlar.has(x));
        const actions = (Array.isArray(kirim.actions) ? kirim.actions : []).filter(x => ruxsatAmallar.has(x));
        return prisma.user.update({
          where: { id },
          data: { allowedSections: JSON.stringify({ sections, actions }) }
        })
      })
    )

    res.json({ message: 'Ruxsatlar saqlandi' })
  } catch (error) { next(error) }
})

// ── INTEGRATIONS HUB STATUS ──
// Centralized status for the Integrations page: which external services
// are actually connected right now. Company-controlled secrets (Wazzup24)
// live in CompanySettings; deployment secrets (Yuboraman.uz, Telephony)
// are env vars set at the hosting provider, since they require a server
// restart to take effect and shouldn't be editable from the UI.
// ── JONLI ULANISH TEKSHIRUVI ──
// "Kalit saqlangan" va "haqiqatan ishlayapti" — ikki xil narsa. Ilgari
// integratsiyalar sahifasi faqat birinchisini bilardi (kalit maydoni
// bo'sh emasmi), shuning uchun token eskirsa/noto'g'ri bo'lsa ham "Ulangan"
// deb ko'rsatib turaverardi. Bu yerda haqiqiy, yengil so'rov yuborib
// tekshiramiz — natija keshlanmaydi (sahifa ochilganda/yangilanganda
// qayta so'raladi), lekin qisqa timeout bilan, sahifa sekinlashmasin.
async function pingWithTimeout(url, options, timeoutMs = 4000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

async function verifyWazzup(apiKey) {
  if (!apiKey) return { verified: null };
  try {
    const res = await pingWithTimeout('https://api.wazzup24.com/v3/channels', {
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (res.ok) return { verified: true };
    if (res.status === 401 || res.status === 403) return { verified: false, verifyError: "Token noto'g'ri yoki eskirgan" };
    return { verified: false, verifyError: `Wazzup24 xato qaytardi (${res.status})` };
  } catch (e) {
    return { verified: null, verifyError: "Tekshirib bo'lmadi — internetni yoki keyinroq urinib ko'ring" };
  }
}

async function verifyMoizvonki(company) {
  if (!company.moizvonkiSubdomain || !company.moizvonkiApiKey || !company.moizvonkiUserName) return { verified: null };
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(company.moizvonkiSubdomain)) return { verified: false, error: "Subdomen noto'g'ri" };
  try {
    const res = await pingWithTimeout(`https://${company.moizvonkiSubdomain}.moizvonki.ru/api/v1/calls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'calls.list', api_key: company.moizvonkiApiKey, user_name: company.moizvonkiUserName, max_results: 1 })
    });
    if (res.ok) return { verified: true };
    return { verified: false, verifyError: "Login/API kalit noto'g'ri yoki subdomen xato" };
  } catch (e) {
    return { verified: null, verifyError: "Tekshirib bo'lmadi — internetni yoki keyinroq urinib ko'ring" };
  }
}
// ── SECURITY: webhook tokenini yangilash ──
// Token barcha tashqi integratsiyalar (lead, ATS, Instagram, 1C...) URL'ida
// yuradi. Sizib chiqsa (log, skrinshot, sobiq xodim) — admin uni bir
// bosishda almashtiradi; eski URL darhol ishlamay qoladi. Yangi token
// kriptografik tasodifiy (cuid emas).
router.post('/webhook-token/rotate', requireRole('admin'), async (req, res, next) => {
  try {
    const token = require('crypto').randomBytes(24).toString('base64url');
    await prisma.tenant.update({ where: { id: req.user.tenantId }, data: { webhookToken: token } });
    const { logAudit } = require('../middleware/auditLog');
    logAudit('WEBHOOK_TOKEN_ROTATED', 'Webhook token yangilandi', req.userId, req.user.email, req.ip);
    res.json({ success: true, webhookToken: token });
  } catch (error) { next(error) }
})

// Sozlamalar → Integratsiyalar: barcha integratsiyalar bitta ro'yxatda
// (holat + sog'lik). Sirlar qaytarilmaydi — services/integrationsOverview.js
router.get('/integrations-overview', requireRole('admin'), requireModule('integrations'), async (req, res, next) => {
  try {
    const company = await getCompanySettings(req.user.tenantId);
    const data = await require('../services/integrationsOverview').buildOverview({
      tenantId: req.user.tenantId,
      company,
      verify: { wazzup: verifyWazzup, moizvonki: verifyMoizvonki }
    });
    res.json(data);
  } catch (error) { next(error) }
});

// "Kerakli vosita yo'qmi?" — so'rov kompaniya faoliyat jurnaliga yoziladi
router.post('/integration-request', requireRole('admin'), requireModule('integrations'), async (req, res, next) => {
  try {
    const text = String((req.body && req.body.text) || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (text.length < 2) return res.status(400).json({ message: 'Qaysi vositani ulamoqchi ekaningizni yozing' });
    // Bir kompaniyadan kuniga 20 tadan ortiq so'rov — jurnalni to'ldirib yubormasin
    const today = await prisma.activityLog.count({
      where: { tenantId: req.user.tenantId, action: 'integration_request', createdAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } }
    });
    if (today >= 20) return res.status(429).json({ message: "Bugun yetarlicha so'rov yuborildi. Ertaga yana yozishingiz mumkin" });
    await prisma.activityLog.create({
      data: { tenantId: req.user.tenantId, userId: req.user.id, action: 'integration_request', details: text }
    });
    res.json({ success: true });
  } catch (error) { next(error) }
});

router.get('/integrations-status', requireRole('admin'), async (req, res, next) => {
  try {
    const company = await getCompanySettings(req.user.tenantId);
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { webhookToken: true } });
    // SECURITY: Wazzup'ga FAQAT Wazzup kaliti yuboriladi. Ilgari Wazzup kaliti
    // bo'lmasa Meta Page Access Token (EAA...) uchinchi tomon API'siga
    // `Bearer` sifatida ketardi (har Integratsiyalar sahifasi ochilganda).
    // Wazzup kaliti qat'iy 32 belgi — instagram.js bilan bir xil qoida.
    const igTok = (company.instagramAccessToken || '').trim();
    const wazzupKey = company.wazzupApiKey || (igTok.length === 32 ? igTok : null);
    // BUG FIX: yuboraman.configured faqat eski YUBORAMAN_SECRET_TOKEN muhit
    // o'zgaruvchisini tekshirar edi — real ulanish har bir tashkilotning
    // O'ZINING webhookToken'i orqali ishlaydi (bu env o'rnatilmagan).
    // Natijada real lead muvaffaqiyatli qabul qilinib turgan bo'lsa ham,
    // sahifa doim "ulanmagan" deb ko'rsatardi. Endi kamida bitta lead
    // qabul qilingani ham tekshiriladi.
    // SHU korxonaga kelgan lead bo'yicha (ilgari audit_logs'dan tenant filtrisiz
    // sanalardi — bitta korxonaga lead tushsa hammada "faol" ko'rinardi).
    let yuboramanEverReceived = false;
    try {
      yuboramanEverReceived = (await prisma.activityLog.count({
        where: { tenantId: req.user.tenantId, details: { contains: 'yuboraman', mode: 'insensitive' } }
      })) > 0;
    } catch (_) {}
    const [wazzupCheck, moizvonkiCheck] = await Promise.all([
      verifyWazzup(wazzupKey),
      verifyMoizvonki(company)
    ]);
    res.json({
      webhookToken: tenant ? tenant.webhookToken : null,
      wazzup: {
        connected: !!wazzupKey,
        ...wazzupCheck,
        pageId: company.instagramPageId || null
      },
      umnico: {
        connected: !!company.umnicoApiToken,
        userId: company.umnicoUserId || null
      },
      yuboraman: {
        configured: !!process.env.YUBORAMAN_SECRET_TOKEN || yuboramanEverReceived
      },
      // Telefoniya holati — SHU korxona sozlamasidan (ilgari global env'dan o'qilardi,
      // tenant ATS ulagan bo'lsa ham "ulanmagan" ko'rinardi)
      telephony: {
        provider: company.telephonyProvider || process.env.TELEPHONY_PROVIDER || 'generic',
        configured: !!(company.telephonyProvider && (company.telephonyApiKey || company.telephonyDomain))
          || !!process.env.TELEPHONY_API_KEY || !!process.env.TELEPHONY_WEBHOOK_SECRET
      },
      moizvonki: {
        connected: !!(company.moizvonkiSubdomain && company.moizvonkiApiKey && company.moizvonkiUserName),
        ...moizvonkiCheck,
        subdomain: company.moizvonkiSubdomain || null,
        userName: company.moizvonkiUserName || null
      },
      telegramBot: {
        configured: !!process.env.TELEGRAM_BOT_TOKEN
      },
      oneC: {
        // Hech qanday parol/kalit saqlanmaydi (token URL'ning o'zi
        // autentifikatsiya) — "ulangan" degani shunchaki 1C hech
        // bo'lmaganda bir marta mahsulot yuborgan degani.
        connected: (await prisma.oneCProductMap.count({ where: { tenantId: req.user.tenantId } })) > 0
      },
      aiProviders: {
        deepseek: !!(company.aiDeepseekKey || process.env.DEEPSEEK_API_KEY),
        xai: !!(company.aiXaiKey || process.env.XAI_API_KEY),
        openai: !!(company.aiOpenaiKey || process.env.OPENAI_API_KEY),
        gemini: !!(company.aiGeminiKey || process.env.GEMINI_API_KEY),
        claude: !!(company.aiClaudeKey || process.env.ANTHROPIC_API_KEY),
        // Chat yordamchisi shu tartibda sinaydi — birinchi mavjud bo'lgani
        // "faol" hisoblanadi (aynan src/routes/ai.js'dagi providers ro'yxati
        // bilan bir xil tartib).
        active: company.aiDeepseekKey || process.env.DEEPSEEK_API_KEY ? 'DeepSeek'
          : company.aiXaiKey || process.env.XAI_API_KEY ? 'Grok (xAI)'
          : company.aiOpenaiKey || process.env.OPENAI_API_KEY ? 'OpenAI'
          : company.aiClaudeKey || process.env.ANTHROPIC_API_KEY ? 'Claude'
          : company.aiGeminiKey || process.env.GEMINI_API_KEY ? 'Gemini'
          : null
      }
    });
  } catch (error) { next(error) }
})

// ── AI MODEL — har bir tashkilot o'z AI provayder kalitini kiritadi ──
// Shu orqali chat yordamchisi (/api/ai/chat) va qo'ng'iroq tahlili
// (aiCallAnalysis.js) ishlaydi. Bo'sh qoldirilsa, tizim global (.env)
// kalitiga qaytadi. Xavfsizlik uchun GET hech qachon haqiqiy kalit
// qiymatini qaytarmaydi — faqat "sozlangan/sozlanmagan".
router.patch('/ai-providers', requireRole('admin'), requireModule('ai'), async (req, res, next) => {
  try {
    const { deepseek, xai, openai, gemini, claude } = req.body
    const data = {}
    if (deepseek !== undefined) data.aiDeepseekKey = String(deepseek).trim() || null
    if (xai !== undefined) data.aiXaiKey = String(xai).trim() || null
    if (openai !== undefined) data.aiOpenaiKey = String(openai).trim() || null
    if (gemini !== undefined) data.aiGeminiKey = String(gemini).trim() || null
    if (claude !== undefined) data.aiClaudeKey = String(claude).trim() || null
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } })
    logAudit('AI_KEYS_UPDATED', `AI provayder kalitlari o'zgartirildi: ${Object.keys(data).join(', ')}`, req.userId, req.user.email, req.ip);
    res.json({ success: true })
  } catch (error) {
    console.error('[Settings AI Providers PATCH Error]:', error);
    sendServerError(res, error, 'Saqlashda ichki xatolik yuz berdi');
  }
})

router.patch('/instagram', requireRole('admin'), requireModule('instagram'), async (req, res, next) => {
  try {
    // DIQQAT: `wazzupApiKey` alohida maydon. Ilgari bu marshrut
    // instagramAccessToken'ni IKKALA ustunga ham yozardi, Wazzup
    // kartochkasi esa o'z kalitini instagramAccessToken sifatida
    // yuborardi. Natijada ikkita butunlay boshqa hisob ma'lumoti bitta
    // ustunni bo'lishib olgan edi:
    //   * Wazzup ulansa -> Meta Page Access Token yo'q bo'lardi;
    //   * Wazzup uzilsa -> Instagram Direct ham uzilardi;
    //   * kodda ularni faqat UZUNLIGI bo'yicha ajratishga urinilardi
    //     (32 belgi = Wazzup, uzunroq = Meta) — mo'rt taxmin.
    // Endi har biri o'z ustuniga yoziladi va ikkalasini bir vaqtda
    // ishlatish mumkin.
    const { instagramAccessToken, instagramPageId, instagramVerifyToken, wazzupApiKey } = req.body
    const existing = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } })

    if (!existing) {
      await prisma.companySettings.create({
        data: {
          tenantId: req.user.tenantId,
          instagramAccessToken: instagramAccessToken !== undefined ? instagramAccessToken : null,
          wazzupApiKey: wazzupApiKey !== undefined ? wazzupApiKey : null,
          instagramPageId: instagramPageId !== undefined ? instagramPageId : null,
          instagramVerifyToken: instagramVerifyToken !== undefined ? instagramVerifyToken : null
        }
      })
    } else {
      const data = {}
      if (instagramAccessToken !== undefined) data.instagramAccessToken = instagramAccessToken || null
      if (wazzupApiKey !== undefined) data.wazzupApiKey = wazzupApiKey || null
      if (instagramPageId !== undefined) data.instagramPageId = instagramPageId
      if (instagramVerifyToken !== undefined) data.instagramVerifyToken = instagramVerifyToken
      await prisma.companySettings.update({
        where: { id: existing.id },
        data
      })
    }
    logAudit('INSTAGRAM_KEYS_UPDATED', 'Instagram/Wazzup kalitlari o\'zgartirildi', req.userId, req.user.email, req.ip);
    res.json({ success: true })
  } catch (error) {
    console.error('[Settings PATCH Error]:', error);
    sendServerError(res, error, 'Saqlashda ichki xatolik yuz berdi');
  }
})

// ── Umnico (Wazzup24'ga muqobil Instagram/Telegram agregatori) ──
// Har bir kompaniya o'zining Umnico shaxsiy kabinetidan olingan API
// tokenini shu yerdan kiritadi — boshqa hech kim (boshqa tenant) buni
// ko'ra olmaydi, faqat o'ziga PATCH qila oladi (requireRole + tenantId).
router.patch('/umnico', requireRole('admin'), requireModule('instagram'), async (req, res, next) => {
  try {
    const { umnicoApiToken, umnicoUserId } = req.body
    const existing = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } })

    const data = {}
    if (umnicoApiToken !== undefined) data.umnicoApiToken = umnicoApiToken ? String(umnicoApiToken).trim() : null
    if (umnicoUserId !== undefined) data.umnicoUserId = umnicoUserId ? Number(umnicoUserId) : null

    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } })
    logAudit('UMNICO_KEYS_UPDATED', 'Umnico tokeni o\'zgartirildi', req.userId, req.user.email, req.ip);
    res.json({ success: true })
  } catch (error) {
    console.error('[Settings Umnico PATCH Error]:', error);
    sendServerError(res, error, 'Saqlashda ichki xatolik yuz berdi');
  }
})

// ── Moizvonki (Android qo'ng'iroqlarni yozib oluvchi xizmat) ──
// Webhook yubormaydi — API'sidan poll qilinadi (src/services/telephony/moizvonkiPoller.js).
router.patch('/moizvonki', requireRole('admin'), requireModule('telephony'), async (req, res, next) => {
  try {
    const { moizvonkiSubdomain, moizvonkiApiKey, moizvonkiUserName } = req.body
    const data = {}
    if (moizvonkiSubdomain !== undefined) {
      const sub = String(moizvonkiSubdomain).trim().replace(/^https?:\/\//i, '').replace(/\.moizvonki\.ru.*$/i, '')
      // SECURITY: subdomen URL'ga `https://${sub}.moizvonki.ru` ko'rinishida
      // qo'yiladi — "169.254.169.254/x?" kabi qiymat hostni almashtirardi (SSRF).
      if (sub && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(sub)) {
        return res.status(400).json({ message: "Subdomen noto'g'ri (faqat lotin harf, raqam va '-')" })
      }
      data.moizvonkiSubdomain = sub || null
    }
    if (moizvonkiApiKey !== undefined) data.moizvonkiApiKey = String(moizvonkiApiKey).trim() || null
    if (moizvonkiUserName !== undefined) data.moizvonkiUserName = String(moizvonkiUserName).trim() || null
    // Sozlamalar o'zgarganda so'nggi qo'ng'iroq kursorini tozalaymiz —
    // yangi ulanish oxirgi 24 soatlik tarixni qayta tekshiradi.
    data.moizvonkiLastCallId = null
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } })

    logAudit('MOIZVONKI_KEYS_UPDATED', 'Moizvonki sozlamalari o\'zgartirildi', req.userId, req.user.email, req.ip);

    // "Saqlash" bosilgach, keyingi 60 soniyalik intervalni kutmasdan,
    // birinchi sinxronizatsiya FONDA ishga tushadi (so'rov ichida emas —
    // ilgari host osilsa "Saqlash" daqiqalab osilib qolardi, audit A-02).
    if (data.moizvonkiSubdomain && data.moizvonkiApiKey && data.moizvonkiUserName) {
      const { pollTenant } = require('../services/telephony/moizvonkiPoller')
      setImmediate(() => pollTenant({ id: req.user.tenantId }).catch(() => {}))
    }

    res.json({ success: true, sync: { ok: true, queued: true } })
  } catch (error) {
    console.error('[Settings Moizvonki PATCH Error]:', error);
    sendServerError(res, error, 'Saqlashda ichki xatolik yuz berdi');
  }
})

module.exports = router
module.exports.getCompanySettings = getCompanySettings
