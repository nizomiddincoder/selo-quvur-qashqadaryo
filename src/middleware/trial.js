/**
 * SINOV (DEMO) MUDDATI — faqat o'qish rejimi
 * ═══════════════════════════════════════════════════════════════
 * /register orqali ochilgan demo korxonaning Tenant.trialEndsAt muddati
 * o'tgach, uning ma'lumoti O'CHIRILMAYDI va kirish YOPILMAYDI — faqat
 * o'zgartirish to'xtaydi: har qanday yo'ldagi POST/PUT/PATCH/DELETE so'rov
 * (/api/* ham, /plans/api kabi sahifa ostidagilar ham) 402 (Payment
 * Required) va aniq xabar bilan qaytadi. GET so'rovlar,
 * sahifalar, login/logout va Sozlamalar → Tarif bo'limi ochiq qoladi, shunda
 * korxona o'z ma'lumotini ko'rib, tarifni faollashtira oladi.
 *
 * Tenant.trialEndsAt = NULL bo'lgan (to'langan/doimiy) korxonaga tegmaydi.
 * resolveTenant'dan KEYIN ulanadi (req.tenant kerak).
 */

const TRIAL_EXEMPT = [
  /^\/api\/auth\/(login|logout|captcha|register)\/?$/i
];

function trialExpired(tenant) {
  if (!tenant || !tenant.trialEndsAt) return false;
  const t = new Date(tenant.trialEndsAt).getTime();
  return Number.isFinite(t) && t < Date.now();
}

function trialReadOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!trialExpired(req.tenant)) return next();
  const url = (req.originalUrl || req.url || '').split('?')[0];
  if (TRIAL_EXEMPT.some(re => re.test(url))) return next();
  return res.status(402).json({
    code: 'TRIAL_EXPIRED',
    message: "Sinov muddati tugadi — tizim faqat o'qish rejimida ishlamoqda. Ma'lumotlaringiz saqlanib qolgan; davom etish uchun Sozlamalar → Tarif bo'limida tarifni faollashtiring.",
    trialEndsAt: req.tenant.trialEndsAt
  });
}

module.exports = { trialReadOnly, trialExpired };
