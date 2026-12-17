const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const prisma = require('../config/database');

// SECURITY: JWT secret ni markazlashtirilgan holda boshqarish
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.warn('[⚠ SECURITY] auth middleware: JWT_SECRET is missing or weak.');
}
const EFFECTIVE_JWT_SECRET = JWT_SECRET || crypto.randomBytes(64).toString('hex');

// SECURITY: JWT'ning "parol versiyasi" — bcrypt hash'idan olingan qisqa
// barmoq izi. Parol o'zgarsa (yoki admin parolni tiklasa) barcha eski API
// tokenlar avtomatik yaroqsiz bo'ladi. Ilgari tokenga BUTUN bcrypt hash
// yozilardi — JWT payload'i shifrlanmagan, ya'ni hash'ni har kim o'qib,
// oflayn buzishga urinishi mumkin edi.
function passwordVersion(passwordHash) {
  return crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 16);
}

// Bearer token imzosi to'g'ri bo'lsa — ichidagi user id (parol versiyasi va
// faollik `protect`da tekshiriladi; bu faqat tenant kontekstini ERTA
// aniqlash uchun — src/middleware/tenant.js).
function tokenUserId(token) {
  try {
    const decoded = jwt.verify(String(token || ''), EFFECTIVE_JWT_SECRET, { algorithms: ['HS256'] });
    return decoded && Number(decoded.id) ? Number(decoded.id) : null;
  } catch (e) { return null; }
}

// Foydalanuvchi aniqlangach tenant (tarif, sinov muddati) ham shu
// foydalanuvchinikiga tenglashtiriladi — resolveTenant so'rov boshida
// sessiya/JWT'dan aniqlagan bo'lsa bu yo'q bo'lib ketadi (keshdan).
async function syncTenant(req, res, tenantId) {
  try { await require('./tenant').attachTenant(req, res, tenantId); } catch (e) { /* tenant jadvalisiz ham ishlasin */ }
}

// mustChangePassword bayrog'i bilan ruxsat etilgan yagona API yo'llar:
// profilni (parolni) yangilash, chiqish, joriy foydalanuvchi.
const MUST_CHANGE_ALLOWED = /^\/api\/(settings\/profile|auth\/(change-password|logout|me|profile))(\/|\?|$)/;

// Protect routes - require authentication
const protect = async (req, res, next) => {
  // Check session
  if (req.session && req.session.userId) {
    // Mutlaq muddat (server.js bilan bir xil: SESSION_ABSOLUTE_HOURS, standart 12)
    const absMs = (Number(process.env.SESSION_ABSOLUTE_HOURS) || 12) * 3600 * 1000;
    if (!req.session.loginAt) req.session.loginAt = Date.now();
    else if (Date.now() - req.session.loginAt > absMs) {
      req.session.destroy(() => {});
      res.clearCookie('__selo_sid');
      return res.status(401).json({ message: 'Unauthorized - Sessiya muddati tugadi' });
    }
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.session.userId },
        select: { id: true, email: true, password: true, fullName: true, role: true, isActive: true, tenantId: true, isPlatformOwner: true, allowedSections: true, mustChangePassword: true }
      });

      if (!user || !user.isActive) {
        req.session.destroy(() => {});
        res.clearCookie('connect.sid');
        res.clearCookie('__selo_sid');
        return res.status(401).json({ message: 'Unauthorized - Sessiya tugagan' });
      }

      // Admin parolni tiklagan: yangi parol qo'yilmaguncha API ham yopiq
      // (ilgari faqat sahifalar yo'naltirilardi, /api/* ochiq qolardi).
      if (user.mustChangePassword && !MUST_CHANGE_ALLOWED.test(req.originalUrl || req.url || '')) {
        return res.status(403).json({ message: 'Avval yangi parol o\'rnating (Sozlamalar → Profil)', mustChangePassword: true });
      }

      if (req.session.passwordHash && req.session.passwordHash !== user.password) {
        req.session.destroy(() => {});
        res.clearCookie('connect.sid');
        res.clearCookie('__selo_sid');
        return res.status(401).json({ message: 'Unauthorized - Parol o\'zgargan' });
      }

      if (!user.isPlatformOwner) {
        const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } });
        if (tenant && tenant.status === 'suspended') {
          req.session.destroy(() => {});
          res.clearCookie('connect.sid');
          res.clearCookie('__selo_sid');
          return res.status(403).json({ message: "Demo muddati tugagan yoki hisobingiz to'xtatilgan." });
        }
      }

      req.session.passwordHash = user.password;
      req.userId = user.id;
      req.tenantId = user.tenantId;
      req.user = {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        tenantId: user.tenantId,
        isPlatformOwner: user.isPlatformOwner,
        allowedSections: user.allowedSections
      };
      await syncTenant(req, res, user.tenantId);
      return next();
    } catch (err) {
      return res.status(500).json({ message: 'Auth middleware xatoligi' });
    }
  }

  // Check JWT token in header
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Unauthorized - No token provided' });
  }

  try {
    const decoded = jwt.verify(token, EFFECTIVE_JWT_SECRET, { algorithms: ['HS256'] });
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, password: true, fullName: true, role: true, isActive: true, tenantId: true, isPlatformOwner: true, allowedSections: true }
    });

    // pv majburiy: eski formatdagi (ichida passwordHash bo'lgan yoki versiyasiz)
    // tokenlar qabul qilinmaydi — `node generate-api-token.js` bilan yangilang.
    if (!user || !user.isActive || !decoded.pv || decoded.pv !== passwordVersion(user.password)) {
      return res.status(401).json({ message: 'Unauthorized - Token yaroqsiz, muddati o\'tgan yoki parol o\'zgargan' });
    }

    if (!user.isPlatformOwner) {
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } });
      if (tenant && tenant.status === 'suspended') {
        return res.status(403).json({ message: "Demo muddati tugagan yoki hisobingiz to'xtatilgan." });
      }
    }

    req.userId = user.id;
    req.tenantId = user.tenantId;
    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      tenantId: user.tenantId,
      isPlatformOwner: user.isPlatformOwner,
      allowedSections: user.allowedSections
    };
    await syncTenant(req, res, user.tenantId);
    next();
  } catch (error) {
    res.status(401).json({ message: 'Unauthorized - Invalid token' });
  }
};

// Rol tekshirish middleware
const requireRole = (...roles) => {
  return (req, res, next) => {
    const userRole = req.user?.role || req.session?.user?.role;
    if (!userRole) {
      if (req.accepts('html') && !req.xhr) return res.redirect('/login');
      return res.status(401).json({ message: 'Unauthorized' });
    }
    if (!roles.includes(userRole)) {
      // API so'roviga doim JSON (fetch() `Accept: */*` yuboradi — ilgari HTML
      // 403 sahifa qaytib, brauzerda "Unexpected token <" chiqardi)
      if (isHtmlPageRequest(req)) {
        return sendForbiddenPage(res, "Bu sahifaga kirishga ruxsatingiz yo'q");
      }
      return res.status(403).json({ message: "Bu sahifaga kirishga ruxsatingiz yo'q" });
    }
    next();
  };
};

// HTML sahifa so'rovimi (API emas, XHR emas)?
function isHtmlPageRequest(req) {
  return req.accepts('html') && !req.xhr && !(req.originalUrl || req.url || '').startsWith('/api');
}
// 403 — ilova uslubidagi sahifa (views/errors/forbidden.ejs); render ishlamasa oddiy HTML
function sendForbiddenPage(res, msg) {
  res.status(403);
  return res.render('errors/forbidden', { message: msg }, (err, html) => {
    if (err) return res.send(`<div style="text-align:center;padding:50px;font-family:sans-serif"><h1>403</h1><p>${msg}</p><a href="/">Bosh sahifaga qaytish</a></div>`);
    res.send(html);
  });
}

// Faqat platforma egasi (barcha tashkilotlarni kuzatuvchi akkount) uchun
const requirePlatformOwner = (req, res, next) => {
  const isOwner = req.user?.isPlatformOwner ?? req.session?.user?.isPlatformOwner;
  if (!isOwner) {
    if (req.accepts('html') && !req.xhr) return res.status(403).send(`
      <div style="text-align:center; padding: 50px; font-family: sans-serif;">
        <h1>403 Forbidden</h1>
        <p>Bu sahifaga kirishga ruxsatingiz yo'q</p>
        <a href="/">Bosh sahifaga qaytish</a>
      </div>
    `);
    return res.status(403).json({ message: "Bu sahifaga faqat platforma egasi kira oladi" });
  }
  next();
};

/**
 * RUXSATLARNI O'QISH
 * ═══════════════════════════════════════════════════════════════
 * `User.allowedSections` ustunida IKKI xil format bo'lishi mumkin:
 *
 *   1) Eski format — oddiy massiv:  ["warehouse","expenses"]
 *      Faqat bo'lim ruxsatlari. Eski o'rnatmalarda shunday saqlangan.
 *
 *   2) Yangi format — obyekt:
 *      { "sections": ["warehouse"], "actions": ["deals.create","warehouse.fill"] }
 *      Bo'lim ruxsati + bo'lim ICHIDAGI amallar ruxsati.
 *
 * Ikkalasi ham qo'llab-quvvatlanadi — mavjud mijozlarning sozlamalari
 * yangilanishdan keyin ham ishlab turaveradi. Yangi format ustun yagona
 * bo'lgani uchun tanlandi: ikkita ustunni bir-biriga mos saqlash qo'shimcha
 * xato manbai bo'lardi.
 */
function parseAccess(user) {
  const bosh = { sections: [], actions: [], belgilangan: false };
  if (!user) return bosh;
  if (!user.allowedSections) {
    // Operatorga ruxsat hali belgilanmagan — kundalik savdo amallari ochiq
    // (src/config/permissions.js → OPERATOR_DEFAULT_ACTIONS)
    if (user.role === 'operator') return { ...bosh, actions: [...require('../config/permissions').OPERATOR_DEFAULT_ACTIONS] };
    return bosh;
  }
  let raw;
  try { raw = JSON.parse(user.allowedSections); } catch (e) { return bosh; }
  if (Array.isArray(raw)) {
    return { sections: raw, actions: [], belgilangan: true };
  }
  if (raw && typeof raw === 'object') {
    return {
      sections: Array.isArray(raw.sections) ? raw.sections : [],
      actions: Array.isArray(raw.actions) ? raw.actions : [],
      belgilangan: true
    };
  }
  return bosh;
}

/**
 * Bo'lim (sahifa) darajasidagi ruxsat.
 * Admin — doim to'liq. Manager — cheklov YOZILMAGAN bo'lsa to'liq (mavjud
 * o'rnatmalar buzilmasin uchun), yozilgan bo'lsa o'sha cheklov amal qiladi.
 * Operator — faqat unga ochilgan bo'limlar.
 */
function hasSectionAccess(user, section) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const a = parseAccess(user);
  // Cheklov yozilmagan bo'lsa faqat MANAGER to'liq ruxsat oladi. (Ilgari
  // `role !== 'operator'` edi — bazaga tushib qolgan noma'lum rol, masalan
  // "Operator" yoki "user", hech qanday cheklovsiz hamma narsaga kirardi.)
  if (user.role === 'manager' && !a.belgilangan) return true;
  return a.sections.includes(section);
}

/**
 * Amal darajasidagi ruxsat — "modul.amal" (masalan "deals.delete").
 *
 * Qoida: agar xodim bo'limning O'ZIGA kira olmasa, uning ichidagi amallar
 * ham yopiq. Bu chalkashlikni oldini oladi — "sdelkani o'chirish" ruxsati
 * bo'lsa-yu, Sdelkalar bo'limi yopiq bo'lsa, bu qarama-qarshilik bo'lardi.
 */
function hasPermission(user, key) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const a = parseAccess(user);
  // Cheklov yozilmagan bo'lsa faqat MANAGER to'liq ruxsat oladi. (Ilgari
  // `role !== 'operator'` edi — bazaga tushib qolgan noma'lum rol, masalan
  // "Operator" yoki "user", hech qanday cheklovsiz hamma narsaga kirardi.)
  if (user.role === 'manager' && !a.belgilangan) return true;
  const [mod] = String(key).split('.');
  // CRM yadrosi (sdelka/mijoz/vazifa) hamma uchun ochiq bo'lim hisoblanadi,
  // shuning uchun ular uchun bo'lim tekshiruvi o'tkazilmaydi.
  const YADRO = ['deals', 'clients', 'tasks'];
  if (!YADRO.includes(mod) && !a.sections.includes(mod)) return false;
  return a.actions.includes(key);
}

const requireSection = (section) => {
  return (req, res, next) => {
    const user = req.user || req.session?.user;
    if (hasSectionAccess(user, section)) return next();
    if (isHtmlPageRequest(req)) {
      return sendForbiddenPage(res, "Bu bo'limga kirishga ruxsatingiz yo'q");
    }
    return res.status(403).json({ message: "Bu bo'limga kirishga ruxsatingiz yo'q", section });
  };
};

/**
 * Amal ruxsatini talab qiluvchi middleware.
 * Ruxsat yo'q bo'lsa 403 va aniq xabar qaytaradi — foydalanuvchi nima
 * yetishmayotganini bilsin.
 */
const requirePermission = (key) => {
  return (req, res, next) => {
    const user = req.user || req.session?.user;
    if (hasPermission(user, key)) return next();
    const msg = "Bu amalni bajarishga ruxsatingiz yo'q";
    if (req.accepts('html') && !req.xhr && !(req.originalUrl || '').startsWith('/api')) {
      return res.status(403).send(`
        <div style="text-align:center; padding: 50px; font-family: sans-serif;">
          <h1>403 Forbidden</h1>
          <p>${msg}</p>
          <a href="/">Bosh sahifaga qaytish</a>
        </div>
      `);
    }
    return res.status(403).json({ message: msg, permission: key });
  };
};

module.exports = { passwordVersion, tokenUserId, protect, requireRole, requirePlatformOwner, hasSectionAccess, requireSection, parseAccess, hasPermission, requirePermission };
