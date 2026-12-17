/**
 * SELO CRM — TARIF (EDITION / PLAN) KONFIGURATSIYASI
 * ═══════════════════════════════════════════════════════════════
 * Bu fayl — tarif matritsasining YAGONA manbasi: qaysi tarifda qaysi
 * modul va integratsiya kartochkasi bor. Server marshrutlari, sidebar,
 * tahlil paneli va integratsiyalar sahifasi hammasi shu yerdan o'qiydi.
 *
 * TARIF QAYERDAN OLINADI (SaaS rejimi):
 *   1) Tenant.plan (basic | pro | premium | selo) — har korxona o'z tarifi
 *      bilan. So'rov davomida tenant src/middleware/tenant.js (resolveTenant)
 *      orqali aniqlanadi va shu modulning AsyncLocalStorage kontekstiga
 *      qo'yiladi; hasModule('x') argumentsiz chaqirilsa ham aynan joriy
 *      so'rovning tenanti tekshiriladi.
 *   2) EDITION konstantasi — faqat ZAXIRA: so'rov konteksti yo'q (fon
 *      vazifalari, ishga tushish, skriptlar) yoki tenant.plan noma'lum
 *      ('legacy', bo'sh) bo'lsa. Bu "build tarifi": scripts/sync-edition.js
 *      Basic/Pro repolarini yasaganda faqat shu qatorni almashtiradi, va
 *      initDb.ensureTenantPlans() tarifi noma'lum tenantlarni shu qiymatga
 *      o'tkazadi. Ya'ni bir korxonali o'rnatmada hammasi avvalgidek ishlaydi,
 *      SaaS'da esa har tenant o'z tarifi bilan yuradi.
 *
 * EDITION o'zgaruvchisi ATAYIN qattiq yozilgan (env orqali emas):
 * mijoz .env faylini tahrirlab o'zini yuqori tarifga ko'chira olmasin.
 *
 * 'history' moduli — OY YOPISH (Tarix): oy oxirida hisob-kitobdan keyin
 * barcha sdelka/xarajat/bajarilgan vazifalar tarixga o'tadi, yangi oy
 * toza boshlanadi (src/services/periodClose.js). Hozircha faqat 'selo'da.
 * 'tariffs' moduli — sdelka kartochkasida TARIF tanlovi (Selo 1/2/3,
 * Individual; src/config/dealTariffs.js). Faqat 'selo'da.
 *
 * 'multiCurrency' moduli — sdelka valyutasi (so'm/$/€) va hisobotlarni
 * Sozlamadagi asosiy valyutada Markaziy bank kursi bilan jamlash
 * (src/services/currency.js). Faqat 'selo'da.
 *
 * 'leadDedupe' moduli — bir mijozdan takroriy lead yangi kartochka ochmaydi,
 * birinchisiga "Dublikat" bo'lib yoziladi (src/services/leadDedupe.js). Faqat 'selo'da.
 *
 * 'dailyReport' moduli — kunlik hisobotni Telegramga yuborish (avtomatik har kuni
 * yoki tugma bilan; src/services/dailyReport.js + dailyReportTelegram.js). Ekrandagi
 * hisobot bo'limi 2026-12-02 da olib tashlangan. Faqat 'selo'da.
 *
 * 'dealSignals' moduli — kartochkada "qanchadan beri javobsiz" taymeri va
 * "Ko'tarmadi" hisoblagichi (src/services/dealSignals.js). Faqat 'selo'da.
 *
 * 'payments' moduli — sdelka kartochkasidagi TO'LOVLAR DAFTARI (1-to'lov,
 * 2-to'lov...; src/services/dealPayments.js). Faqat 'selo'da: mijozlarga
 * sotiladigan tariflarda yoqilmagan.
 *
 * Tariflar (narxlar jadvali bo'yicha):
 *   basic   — BOSHLANG'ICH: faqat CRM yadrosi
 *   pro     — STANDART: basic + nasiya, kanallar, ombor, xarajatlar
 *   premium — PREMIUM: to'liq tizim (AI, KPI, Trello, qo'shimchalar)
 *   selo    — SELO'NING O'ZI uchun (o'z sotuv bo'limimiz, HR, SMS):
 *             mijozlarga sotilmaydi; sidebar'da faqat kelishilgan 12 bo'lim
 */

const { AsyncLocalStorage } = require('async_hooks');

const EDITION = 'premium';

// EDITION noto'g'ri yozilib qolsa ham tizim premium matritsa bilan ishlayveradi
// (ilgari ham shunday edi: `EDITION_MODULES[EDITION] || EDITION_MODULES.premium`).
const FALLBACK_PLAN = Object.prototype.hasOwnProperty.call({ basic: 1, pro: 1, premium: 1, selo: 1, quvur: 1 }, EDITION) ? EDITION : 'premium';

/** Har bir tarifda yoqilgan modullar. */
const EDITION_MODULES = {
  // BOSHLANG'ICH — CRM yadrosi + Qarzdorlik (mijoz so'rovi bo'yicha
  // qo'shildi: "Qarzdorlar" bo'limi Pro/Premium'dagi kabi ko'rinsin).
  basic: [
    'dashboard', 'deals', 'clients', 'tasks', 'nasiya',
    'settings', 'integrations'
  ],

  // STANDART — CRM + moliya-savdo qismlari va aloqa kanallari.
  pro: [
    'dashboard', 'deals', 'clients', 'tasks',
    'nasiya', 'instagram', 'telegram', 'telephony', 'warehouse', 'expenses',
    'settings', 'integrations'
  ],

  // SELO — Selo kompaniyasining o'zi uchun (mijozlarga sotilmaydi).
  // Faqat kelishilgan bo'limlar: Tahlil, Sdelka, Vazifa, Mijozlar, Instagram,
  // Telegram, Telefoniya, SMS rassilka, HR (Oylik & KPI), Xarajatlar,
  // Trello, Selo AI. Nasiya, Ombor va Davomat ATAYIN yo'q (Davomat kodi
  // tayyor — kerak bo'lsa 'attendance' ni shu ro'yxatga qo'shish kifoya).
  selo: [
    'dashboard', 'deals', 'clients', 'tasks',
    'instagram', 'telegram', 'telephony', 'sms',
    'kpi', 'expenses', 'trello', 'history', 'payments', 'tariffs', 'multiCurrency', 'leadDedupe', 'dealSignals', 'dailyReport',
    'ai', 'telephonyAi',
    'settings', 'integrations'
  ],

  // QUVUR — politilen quvur ishlab chiqaruvchi mijoz (bitta kompaniya): ishlab chiqarish, ombor, tannarx, nasiya, SMS, davomat.
  quvur: [
    'dashboard', 'deals', 'clients', 'nasiya', 'expenses', 'sms', 'attendance', 'kpi', 'history', 'payments', 'multiCurrency',
    'ai', 'telegram', 'quvur', 'settings', 'integrations'
  ],

  // PREMIUM — barcha modullar.
  premium: [
    'dashboard', 'deals', 'clients', 'tasks',
    'nasiya', 'instagram', 'telegram', 'telephony', 'warehouse', 'expenses',
    'ai', 'telephonyAi', 'kpi', 'trello', 'extras',
    'settings', 'integrations'
  ]
};

/** Integratsiyalar sahifasida ko'rinadigan kartochkalar. */
const EDITION_INTEGRATIONS = {
  // Boshlang'ichda ham lead qabul qiluvchi kerak — Yuboraman.uz qoladi.
  basic: ['yuboraman'],
  pro: ['yuboraman', 'telegram', 'instagram', 'telephony', 'wazzup', 'umnico', 'onec'],
  premium: ['yuboraman', 'telegram', 'instagram', 'telephony', 'wazzup', 'umnico', 'onec', 'ai'],
  selo: ['yuboraman', 'website', 'telegram', 'instagram', 'telephony', 'wazzup', 'umnico', 'ai', 'eskiz'],
  quvur: ['telegram', 'ai', 'eskiz']
};

const EDITION_LABELS = {
  basic: "Boshlang'ich",
  pro: 'Standart',
  premium: 'Premium',
  selo: 'Pro (Selo)',
  quvur: 'Quvur ishlab chiqarish'
};

/** Modul nomlari — Sozlamalar → Tarif ro'yxati uchun (inson o'qiydigan). */
const MODULE_LABELS = {
  dashboard: 'Tahlil paneli',
  deals: 'Sdelkalar',
  clients: 'Mijozlar',
  tasks: 'Vazifalar',
  nasiya: 'Nasiya va qarzdorlik',
  instagram: 'Instagram',
  telegram: 'Telegram',
  telephony: 'Telefoniya',
  warehouse: 'Ombor',
  expenses: 'Xarajatlar',
  ai: "Sun'iy intellekt (AI)",
  telephonyAi: "AI qo'ng'iroq tahlili",
  kpi: 'Oylik va KPI',
  trello: 'Trello (vazifa taxtasi)',
  extras: "Qo'shimchalar (haydovchilar, filiallar, rejalar)",
  sms: 'SMS rassilka',
  history: 'Oy yopish (Tarix)',
  payments: "To'lovlar daftari",
  tariffs: 'Sdelka tariflari',
  multiCurrency: "Ko'p valyuta",
  leadDedupe: 'Lead dublikatlari',
  dealSignals: 'Lid signallari',
  attendance: 'Davomat',
  quvur: 'Quvur: ombor, ishlab chiqarish, tannarx',
  settings: 'Sozlamalar',
  integrations: 'Integratsiyalar'
};

/** Mijozga sotiladigan/tanlanadigan tarif nomlari. */
const PLANS = Object.keys(EDITION_MODULES);

function isValidPlan(plan) {
  return typeof plan === 'string' && Object.prototype.hasOwnProperty.call(EDITION_MODULES, plan);
}

// ── Joriy so'rovning tenanti (AsyncLocalStorage) ──
// resolveTenant har so'rov uchun runWithTenant(tenant, next) chaqiradi; store
// — o'zgaruvchan konteyner, chunki `protect` (JWT so'rovlari) tenantni
// keyinroq aniqlashtirishi mumkin (setCurrentTenant).
const tenantStorage = new AsyncLocalStorage();

function runWithTenant(tenant, fn) {
  return tenantStorage.run({ tenant: tenant || null }, fn);
}

function setCurrentTenant(tenant) {
  const store = tenantStorage.getStore();
  if (store) store.tenant = tenant || null;
}

function currentTenant() {
  const store = tenantStorage.getStore();
  return store ? store.tenant : null;
}

/**
 * Kontekstdan tarif nomini aniqlaydi. ctx:
 *   - 'pro' kabi satr;
 *   - { plan } tenant obyekti;
 *   - { tenant: { plan } } so'rov (req) obyekti;
 *   - bo'sh — joriy so'rov tenanti (AsyncLocalStorage), u ham bo'lmasa EDITION.
 * Noma'lum/bo'sh plan → EDITION (build tarifi) zaxirasi.
 */
function planOf(ctx) {
  let plan = null;
  if (typeof ctx === 'string') plan = ctx;
  else if (ctx && typeof ctx === 'object') {
    if (ctx.tenant && typeof ctx.tenant === 'object') plan = ctx.tenant.plan;
    else plan = ctx.plan;
  } else if (ctx === undefined || ctx === null) {
    const t = currentTenant();
    plan = t ? t.plan : null;
  }
  return isValidPlan(plan) ? plan : FALLBACK_PLAN;
}

function modulesFor(ctx) {
  return EDITION_MODULES[planOf(ctx)];
}

function integrationsFor(ctx) {
  return EDITION_INTEGRATIONS[planOf(ctx)];
}

function labelFor(ctx) {
  const p = planOf(ctx);
  return EDITION_LABELS[p] || p;
}

/** Modul shu tarifda bormi? ctx berilmasa — joriy so'rov tenanti / EDITION. */
function hasModule(name, ctx) {
  return modulesFor(ctx).includes(name);
}

/** Integratsiya kartochkasi shu tarifda ko'rinadimi? */
function hasIntegration(name, ctx) {
  return integrationsFor(ctx).includes(name);
}

/**
 * Sozlamalar → Tarif sahifasi uchun jamlangan ma'lumot.
 */
function planInfo(tenant) {
  const plan = planOf(tenant);
  const enabled = EDITION_MODULES[plan];
  const trialEndsAt = tenant && tenant.trialEndsAt ? new Date(tenant.trialEndsAt) : null;
  const now = Date.now();
  const trialExpired = !!(trialEndsAt && trialEndsAt.getTime() < now);
  const daysLeft = trialEndsAt ? Math.max(0, Math.ceil((trialEndsAt.getTime() - now) / 86400000)) : null;
  return {
    plan,
    label: EDITION_LABELS[plan] || plan,
    isDemo: !!(tenant && tenant.isDemo),
    trialEndsAt,
    trialExpired,
    daysLeft,
    modules: Object.keys(MODULE_LABELS).map(key => ({ key, label: MODULE_LABELS[key], enabled: enabled.includes(key) }))
  };
}

/**
 * Marshrut himoyachisi: modul tenant tarifida yo'q bo'lsa, so'rov shu yerda
 * to'xtaydi. Sidebar'dan havolani yashirish yetarli emas — foydalanuvchi
 * URL'ni qo'lda yozib kirishga urinishi mumkin, shuning uchun server
 * darajasida ham yopiladi. Tenant — req.tenant (resolveTenant); u bo'lmasa
 * AsyncLocalStorage konteksti, u ham bo'lmasa EDITION.
 */
function requireModule(name) {
  return (req, res, next) => {
    const ctx = (req && req.tenant) ? req.tenant : undefined;
    if (hasModule(name, ctx)) return next();
    const msg = `Bu bo'lim ${labelFor(ctx)} tarifiga kirmaydi`;
    // DIQQAT: req.path mount nuqtasiga NISBIY bo'ladi (app.use('/api/x', ...)
    // ichida u '/' bo'lib qoladi), shuning uchun to'liq URL tekshiriladi —
    // aks holda API so'roviga HTML sahifa qaytib, JSON kutayotgan mijoz
    // kodini sindiradi.
    const isApi = (req.originalUrl || req.url || '').startsWith('/api');
    if (isApi || req.xhr || !req.accepts('html')) {
      return res.status(404).json({ message: msg });
    }
    return res.status(404).render('errors/module-disabled');
  };
}

module.exports = {
  // Tarif nomlari ro'yxati (scripts/sync-edition.js shu yerdan o'qiydi)
  __EDITION_MODULES: EDITION_MODULES,
  EDITION,
  EDITION_LABEL: EDITION_LABELS[FALLBACK_PLAN],
  EDITION_LABELS,
  MODULE_LABELS,
  PLANS,
  // Build (zaxira) tarifining ro'yxatlari — tenant konteksti yo'q joylar uchun
  modules: EDITION_MODULES[FALLBACK_PLAN],
  integrations: EDITION_INTEGRATIONS[FALLBACK_PLAN],
  isValidPlan,
  planOf,
  modulesFor,
  integrationsFor,
  labelFor,
  planInfo,
  hasModule,
  hasIntegration,
  requireModule,
  runWithTenant,
  setCurrentTenant,
  currentTenant
};
