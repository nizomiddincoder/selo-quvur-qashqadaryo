/**
 * CSRF (Cross-Site Request Forgery) Himoya Middleware — Selo CRM
 *
 * Double Submit Cookie + Session Token pattern.
 *
 * Qanday ishlaydi:
 * 1. Har bir sessiya uchun noyob CSRF token yaratiladi va sessiyada saqlanadi.
 * 2. Server har bir javobda `XSRF-TOKEN` cookie'sini yuboradi (JS o'qiy oladi).
 * 3. Har bir mutating so'rov (POST/PUT/PATCH/DELETE) da:
 *    - `X-CSRF-Token` header yoki `_csrf` body maydonidan token olinadi
 *    - Sessiyada saqlangan token bilan solishtiriladi
 *    - Mos kelmasa — 403 Forbidden
 *
 * API (Bearer token bilan autentifikatsiya) so'rovlari chetlab o'tiladi,
 * chunki ular session/cookie'ga bog'liq emas va shuning uchun CSRF'ga
 * moyil emas.
 *
 * Webhook endpoint'lari ham chetlab o'tiladi — ular tashqi xizmatlardan
 * keladi va o'zlarining autentifikatsiya mexanizmlari (signature, token) bor.
 */

const crypto = require('crypto');

// CSRF tekshiruvidan chetlab o'tiladigan yo'llar — bular yoki tashqi xizmatlar
// tomonidan chaqiriladi (webhook) yoki o'zlarining alohida autentifikatsiya
// mexanizmlari bor (Bearer JWT). Barcha path'lar kichik harfda solishtiriladi.
// SECURITY: faqat ANIQ tashqi webhook yo'llari (prefiks emas — prefiks
// bilan "/api/umnico" sessiyali "/api/umnico/send" ni ham ochib qo'yardi).
// Ular sessiya cookie'siz keladi va o'z tokeni bilan tekshiriladi.
// /api/auth/register, /logout, /push/subscribe ilgari shu ro'yxatda edi —
// ular sessiya bilan ishlaydi, shuning uchun endi CSRF himoyasida.
const CSRF_EXEMPT_PATTERNS = [
  /^\/api\/webhooks?(\/|$)/,              // webhook.js — hamma marshrut :token bilan
  /^\/api\/1c\/[^/]+\/?$/,                 // 1C CommerceML almashinuvi
  /^\/api\/telephony\/webhook(\/[^/]+)?\/?$/,
  /^\/api\/instagram\/webhook(\/[^/]+)?\/?$/,
  /^\/api\/umnico\/webhook(\/[^/]+)?\/?$/,
  /^\/api\/sms\/callback\/[^/]+\/?$/,    // Eskiz.uz yetkazilganlik holati
  /^\/api\/auth\/(login|captcha)\/?$/      // sessiyadan oldingi so'rovlar
];

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * CSRF token generatsiya qilish (sessiyada hali bo'lmasa).
 */
function generateCsrfToken(req) {
  if (!req.session) return null;
  if (!req.session.csrfToken) {
    // Faqat server tomonida yaratiladi. (Ilgari cookie'dagi qiymatni ham
    // "qabul qilib olardi" — bu double-submit'ni cookie-tossing'ga ochiq
    // qoldirardi; poyga holati esa endi meta-teg orqali hal qilingan.)
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

/**
 * CSRF himoya middleware.
 * - GET/HEAD/OPTIONS so'rovlarda — token yaratadi va cookie'ga qo'yadi
 * - POST/PUT/PATCH/DELETE so'rovlarda — tokenni tekshiradi
 */
function csrfProtection(req, res, next) {
  // API (Bearer token) so'rovlari CSRF'ga moyil emas — lekin FAQAT sessiya
  // cookie'si YO'Q bo'lsa. Aks holda "Authorization: Bearer x" + brauzer
  // cookie'si bilan CSRF chetlab o'tilar, `protect` esa cookie bo'yicha
  // autentifikatsiya qilardi.
  const authHeader = req.headers.authorization;
  const hasSessionCookie = /(?:^|;\s*)(__selo_sid|connect\.sid)=/.test(req.headers.cookie || '');
  if (authHeader && authHeader.startsWith('Bearer ') && !hasSessionCookie) {
    req.csrfSkippedForBearer = true;
    return next();
  }

  if (CSRF_EXEMPT_PATTERNS.some(re => re.test(req.path.toLowerCase()))) {
    return next();
  }

  // Token yaratish (agar sessiya mavjud bo'lsa)
  const token = generateCsrfToken(req);

  // Cookie'ga tokenni yozish (JS o'qiy olishi uchun httpOnly: false)
  if (token) {
    res.cookie('XSRF-TOKEN', token, {
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/'
    });
  }

  // Safe method'larda tekshiruv kerak emas
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // Mutating method'larda token tekshiruvi (Header, Body yoki Double Submit Cookie)
  const clientToken = req.headers['x-csrf-token'] ||
                      req.headers['x-xsrf-token'] ||
                      req.body?._csrf;

  const isValid = Boolean(token && timingSafeEqualStr(String(clientToken || ''), token));

  if (!isValid) {
    console.warn(`[CSRF] ⛔ Token mos kelmadi. IP: ${req.ip}, Path: ${req.path}, Method: ${req.method}`);
    return res.status(403).json({
      error: 'Forbidden',
      message: 'CSRF token noto\'g\'ri yoki mavjud emas. Sahifani yangilab qayta urinib ko\'ring.'
    });
  }

  next();
}

/**
 * EJS shablon uchun CSRF tokenni res.locals'ga qo'shish.
 * Shablonlarda: <input type="hidden" name="_csrf" value="<%= csrfToken %>">
 * yoki meta tag: <meta name="csrf-token" content="<%= csrfToken %>">
 */
function csrfTemplateHelper(req, res, next) {
  if (req.session) {
    res.locals.csrfToken = generateCsrfToken(req);
  } else {
    res.locals.csrfToken = '';
  }
  next();
}

module.exports = {
  csrfProtection,
  csrfTemplateHelper,
  generateCsrfToken
};
