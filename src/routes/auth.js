const express = require('express')
const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const prisma = require('../config/database')
const { protect } = require('../middleware/auth')
const { rateLimiter } = require('../middleware/security')
const { logAudit } = require('../middleware/auditLog')

const router = express.Router()

// ── SECURITY: Kuchli parol tekshiruvi ──
// Parol siyosati — yagona manba: src/utils/password.js
const { validatePassword } = require('../utils/password');

// ── BRUTE FORCE HIMOYASI ──
// Ikki qatlam:
//  • email+IP juftligi: 5 xato → 15 daqiqa blok. (Ilgari faqat email
//    bo'yicha edi — begona odam 15 daqiqada 5 so'rov bilan istalgan
//    adminni doimiy bloklab qo'ya olardi.)
//  • faqat email (tarqatilgan hujum): 30 xato / 15 daqiqa → blok.
// Barcha yozuvlar oyna tugagach tozalanadi (xotira cheksiz o'smaydi).
const loginAttempts = new Map();
const MAX_ATTEMPTS = 5;
const MAX_ATTEMPTS_PER_ACCOUNT = 30;
const LOCKOUT_MS = 15 * 60 * 1000;

function attemptKeys(email, ip) {
  const e = String(email || '').toLowerCase();
  return [{ key: `ip:${ip}|${e}`, max: MAX_ATTEMPTS }, { key: `acct:${e}`, max: MAX_ATTEMPTS_PER_ACCOUNT }];
}

function checkBruteForce(email, ip) {
  const now = Date.now();
  for (const { key } of attemptKeys(email, ip)) {
    const r = loginAttempts.get(key);
    if (r && r.lockedUntil && now < r.lockedUntil) {
      return { blocked: true, remainSec: Math.ceil((r.lockedUntil - now) / 1000) };
    }
  }
  return { blocked: false };
}

function recordFailedLogin(email, ip) {
  const now = Date.now();
  for (const { key, max } of attemptKeys(email, ip)) {
    let r = loginAttempts.get(key);
    if (!r || now - r.first > LOCKOUT_MS) r = { count: 0, first: now, lockedUntil: null };
    r.count++;
    if (r.count >= max) {
      r.lockedUntil = now + LOCKOUT_MS;
      console.warn(`[Brute Force] ${key.split('|')[0]} — ${max} marta noto'g'ri, 15 daqiqa bloklandi`);
    }
    loginAttempts.set(key, r);
  }
}

function clearLoginAttempts(email, ip) {
  loginAttempts.delete(attemptKeys(email, ip)[0].key);
}

setInterval(() => {
  const now = Date.now();
  for (const [key, r] of loginAttempts) {
    if ((r.lockedUntil && now >= r.lockedUntil) || (!r.lockedUntil && now - r.first > LOCKOUT_MS)) {
      loginAttempts.delete(key);
    }
  }
}, 5 * 60 * 1000).unref();

// Noma'lum email uchun ham bcrypt bajariladi — javob vaqti email bazada
// bor-yo'qligini oshkor qilmasin (timing oracle).
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);

// ── CAPTCHA: oddiy matematik so'rov, avtomatlashtirilgan login urinishlaridan
// himoya qilish uchun. Javob faqat sessiyada saqlanadi (mijozga hech qachon
// yuborilmaydi) va har bir urinishdan keyin — muvaffaqiyatli bo'lsa ham,
// noto'g'ri bo'lsa ham — darhol o'chiriladi, shu bilan bir xil javobni
// qayta-qayta sinab ko'rish (replay) imkonsiz bo'ladi.
function generateCaptcha(req) {
  const a = Math.floor(Math.random() * 9) + 1;
  const b = Math.floor(Math.random() * 9) + 1;
  const useMinus = Math.random() < 0.5 && a >= b;
  const answer = useMinus ? a - b : a + b;
  const question = useMinus ? `${a} - ${b}` : `${a} + ${b}`;
  req.session.captchaAnswer = answer;
  req.session.captchaExpires = Date.now() + 5 * 60 * 1000;
  return question;
}

function buildUserPayload(user) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    tenantId: user.tenantId,
    isPlatformOwner: user.isPlatformOwner
  }
}

// POST /api/auth/signup — eski manzil: endi /register sahifasiga yo'naltiradi.
router.post('/signup', rateLimiter(10, 60000), (req, res) => {
  return res.status(410).json({ message: "Ro'yxatdan o'tish uchun /register sahifasidan foydalaning" });
});

// ── YANGI KORXONA RO'YXATDAN O'TISHI (SaaS) ──
// POST /api/auth/register — ochiq (autentifikatsiyasiz) manzil: korxona
// nomi, ism, email, telefon, parol → 14 kunlik demo tenant (plan 'pro'),
// admin foydalanuvchi, standart voronka, ixtiyoriy namuna ma'lumotlar —
// bitta tranzaksiyada (src/services/registration.js). Keyin avtomatik
// kirish (sessiya). Xodim qo'shish bu yerda EMAS — POST /api/settings/users
// (faqat admin, o'z tenanti ichida).
//
// Himoya: IP bo'yicha rate limit (15 daqiqada 10 ta urinish), honeypot
// maydoni (`website` — odam ko'rmaydi, bot to'ldiradi), parol siyosati
// (src/utils/password.js), CSRF (sahifa tokeni bilan).
const { registerCompany, validateRegistration, RegistrationError, isEmailConflict } = require('../services/registration');

router.post('/register', rateLimiter(10, 15 * 60 * 1000), async (req, res, next) => {
  try {
    // Bitta kompaniya (quvur mijozi) rejimi: yangi korxona ochish yopiq. Ochish: ALLOW_REGISTRATION=true
    if (process.env.ALLOW_REGISTRATION !== 'true') return res.status(404).json({ message: 'Topilmadi' });
    // Kirgan foydalanuvchi sessiyasi jimgina boshqa korxona adminiga
    // almashib ketmasin — avval chiqsin.
    if (req.session && req.session.userId) {
      return res.status(400).json({ message: "Siz tizimga kirgansiz. Yangi korxona ochish uchun avval chiqing." });
    }
    // Honeypot: ko'rinmas maydon to'ldirilgan — bot. Jim rad etiladi.
    if (req.body && typeof req.body.website === 'string' && req.body.website.trim()) {
      logAudit('REGISTER_BLOCKED', `Honeypot: ${String(req.body.email || '').slice(0, 100)}`, null, null, req.ip);
      return res.status(400).json({ message: "So'rov rad etildi" });
    }

    const v = validateRegistration(req.body);
    if (v.error) return res.status(400).json({ message: v.error });

    let result;
    try {
      result = await registerCompany(v.value);
    } catch (e) {
      if (e instanceof RegistrationError) return res.status(e.status).json({ message: e.message });
      // Poyga: tekshiruvdan keyin, yozishdan oldin xuddi shu email kiritilgan
      if (isEmailConflict(e)) return res.status(409).json({ message: "Bu email allaqachon ro'yxatdan o'tgan — tizimga kiring" });
      throw e;
    }
    const { tenant, admin, demo } = result;
    logAudit('TENANT_REGISTER', `Yangi korxona: ${tenant.name} (#${tenant.id}), admin: ${admin.email}${demo ? ', namuna ma\'lumotlar' : ''}`, admin.id, admin.email, req.ip);

    // Avtomatik kirish — login bilan bir xil tartib (sessiya ID yangilanadi,
    // CSRF token almashtiriladi, javob sessiya saqlangach ketadi).
    const payload = buildUserPayload(admin);
    req.session.regenerate((regenErr) => {
      if (regenErr) return next(regenErr);
      req.session.userId = admin.id;
      req.session.passwordHash = admin.password;
      req.session.user = payload;
      req.session.loginAt = Date.now();
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      res.cookie('XSRF-TOKEN', req.session.csrfToken, {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/'
      });
      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        res.status(201).json({
          message: "Korxona ro'yxatdan o'tdi",
          user: payload,
          tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan, trialEndsAt: tenant.trialEndsAt, isDemo: tenant.isDemo },
          demo: demo || null,
          redirect: '/'
        });
      });
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/auth/captcha — login formasi uchun yangi matematik so'rov
router.get('/captcha', rateLimiter(30, 60000), (req, res) => {
  const question = generateCaptcha(req);
  res.json({ question });
});

// Login route — brute force himoyasi + rate limiting + captcha
router.post('/login', rateLimiter(20, 60000), async (req, res, next) => {
  try {
    const { email, password, captchaAnswer } = req.body

    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password ||
        email.length > 254 || password.length > 200) {
      return res.status(400).json({ message: 'Email va parol majburiy' })
    }

    const emailTrimmed = email.trim();
    const targetEmail = emailTrimmed;

    // Captcha — HAR DOIM majburiy. Javob faqat sessiyada (login sahifasi
    // yoki /captcha uni yozadi) va bir martalik. (Ilgari sessiyada javob
    // bo'lmasa tekshiruv o'tkazib yuborilardi — /login sahifasini ochmasdan
    // to'g'ridan-to'g'ri POST qilgan bot captcha'ni umuman ko'rmasdi.)
    const expectedCaptcha = req.session.captchaAnswer;
    const captchaExpired = !req.session.captchaExpires || Date.now() > req.session.captchaExpires;
    req.session.captchaAnswer = null;
    req.session.captchaExpires = null;

    if (expectedCaptcha === undefined || expectedCaptcha === null || captchaExpired ||
        captchaAnswer === undefined || captchaAnswer === null || String(captchaAnswer).trim() === '' ||
        Number(captchaAnswer) !== Number(expectedCaptcha)) {
      logAudit('LOGIN_BLOCKED', `Captcha xato: ${emailTrimmed}`, null, emailTrimmed, req.ip);
      return res.status(400).json({ message: "Xavfsizlik javobi noto'g'ri", captchaExpired: true });
    }

    // Brute force tekshiruvi
    const bruteCheck = checkBruteForce(emailTrimmed, req.ip);
    if (bruteCheck.blocked) {
      logAudit('LOGIN_BLOCKED', `Brute force: ${emailTrimmed}, qolgan: ${bruteCheck.remainSec}s`, null, emailTrimmed, req.ip);
      return res.status(429).json({
        message: `Juda ko'p noto'g'ri urinish. ${Math.ceil(bruteCheck.remainSec / 60)} daqiqadan keyin qayta urinib ko'ring.`,
        retryAfter: bruteCheck.remainSec
      });
    }

    // Email registrga sezgir emas: "Admin@x.uz" va "admin@x.uz" bitta hisob
    // (xodim qo'shishda email kichik harfga keltirib saqlanadi).
    let user = await prisma.user.findFirst({ where: { email: { equals: targetEmail, mode: 'insensitive' } } });

    // SECURITY: email topilmasa ham bcrypt bajariladi va javob bir xil —
    // na matn, na vaqt bo'yicha email mavjudligini aniqlab bo'lmaydi.
    const isMatch = await bcrypt.compare(password, user ? user.password : DUMMY_HASH)
    if (!user || !isMatch) {
      recordFailedLogin(emailTrimmed, req.ip)
      logAudit('LOGIN_FAILED', user ? `Noto'g'ri parol: ${emailTrimmed}` : `Email topilmadi: ${emailTrimmed}`, user ? user.id : null, emailTrimmed, req.ip)
      return res.status(401).json({ message: 'Email yoki parol noto\'g\'ri' })
    }

    if (!user.isActive) {
      logAudit('LOGIN_BLOCKED', `Bloklangan foydalanuvchi kirishga urindi: ${emailTrimmed}`, user.id, emailTrimmed, req.ip);
      return res.status(403).json({ message: 'Akkountingiz bloklangan. Administratorga murojaat qiling.' })
    }

    if (!user.isPlatformOwner) {
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } });
      if (tenant && tenant.status === 'suspended') {
        logAudit('LOGIN_BLOCKED', `To'xtatilgan tashkilot foydalanuvchisi kirishga urindi: ${emailTrimmed}`, user.id, emailTrimmed, req.ip);
        return res.status(403).json({ message: "Demo muddati tugagan yoki hisobingiz to'xtatilgan. Administratorga murojaat qiling." })
      }
    }

    // Muvaffaqiyatli login — brute force hisoblagichni tozalash
    clearLoginAttempts(emailTrimmed, req.ip);

    const payload = buildUserPayload(user)

    // SECURITY: SESSION FIXATION himoyasi — login muvaffaqiyatli bo'lganda
    // sessiya ID'si albatta YANGILANISHI kerak. Aks holda: tajovuzkor
    // qurbonga (masalan link orqali) o'zi bilgan session ID'ni "o'rnatib
    // qo'yishi" (fixate), qurbon shu sessiya bilan tizimga kirishi, va
    // tajovuzkor OLDINDAN bilgan shu sessiya ID'si orqali qurbonning
    // autentifikatsiya qilingan sessiyasini "ushlab olishi" mumkin edi —
    // chunki bu yerda avval session ID o'zgarmasdan faqat ichiga
    // userId/user yozilardi. req.session.regenerate() yangi, tasodifiy
    // session ID generatsiya qiladi va uni cookie'ga yozadi; shundan
    // keyingina autentifikatsiya ma'lumotlari yangi sessiyaga yoziladi.
    req.session.regenerate((regenErr) => {
      if (regenErr) return next(regenErr);

      req.session.userId = user.id
      req.session.passwordHash = user.password
      req.session.user = payload
      req.session.loginAt = Date.now()

      // SECURITY: login'dan keyin CSRF token ham yangilanadi — login'dan
      // oldingi (anonim) sessiyadagi token autentifikatsiyadan keyin
      // ishlatilmasin. Cookie'dagi eski tokenni qabul qilmaslik uchun
      // generateCsrfToken() emas, to'g'ridan-to'g'ri yangi qiymat.
      req.session.csrfToken = crypto.randomBytes(32).toString('hex')
      res.cookie('XSRF-TOKEN', req.session.csrfToken, {
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/'
      })

      // Brauzer sessiya cookie'si bilan ishlaydi — JWT qaytarilmaydi. (Ilgari
      // har login'da 24 soatlik Bearer token ham berilardi: frontend uni
      // ishlatmasdi, logout uni bekor qilmasdi — faqat o'g'irlanishi mumkin
      // bo'lgan ortiqcha kalit edi.) Integratsiyalar uchun API token:
      // node generate-api-token.js

      // Javob sessiya store'ga yozilgandan keyingina ketsin — aks holda
      // keyingi so'rov eski (hali saqlanmagan) sessiya bilan kelishi mumkin.
      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        logAudit('LOGIN_SUCCESS', `Muvaffaqiyatli kirish: ${email}`, user.id, email, req.ip);
        res.json({ message: 'Kirish muvaffaqiyatli', user: payload })
      });
    });
  } catch (error) {
    next(error)
  }
})

// Logout route (POST — API)
router.post('/logout', (req, res, next) => {
  const userId = req.session?.userId;
  const email = req.session?.user?.email;

  if (!req.session) {
    return res.json({ message: 'Chiqish muvaffaqiyatli' })
  }
  const closeSockets = req.app.get('closeSockets');
  if (closeSockets) closeSockets({ sid: req.sessionID });
  req.session.destroy((err) => {
    if (err) return next(err)
    res.clearCookie('__selo_sid')
    logAudit('LOGOUT', `Chiqish: ${email || 'unknown'}`, userId, email, req.ip);
    res.json({ message: 'Chiqish muvaffaqiyatli' })
  })
})

// GET /auth/logout (page redirect)
// GET /logout UI'da ishlatilmaydi (main.js POST qiladi). GET orqali sessiya
// yo'q qilinsa, istalgan sayt <img src="/api/auth/logout"> bilan
// foydalanuvchini majburan chiqarib yuborardi (logout CSRF). Endi GET faqat
// login sahifasiga yo'naltiradi; haqiqiy chiqish — POST (CSRF himoyasida).
router.get('/logout', (req, res) => {
  res.redirect(req.session && req.session.userId ? '/' : '/login')
})

// Change password
router.post('/change-password', protect, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body
    if (!currentPassword || !newPassword) return res.status(400).json({ message: 'Barcha maydonlar majburiy' })
    const pwErr = validatePassword(newPassword);
    if (pwErr) return res.status(400).json({ message: pwErr })

    const user = await prisma.user.findUnique({ where: { id: req.userId } })
    if (!user) return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })

    const isMatch = await bcrypt.compare(currentPassword, user.password)
    if (!isMatch) return res.status(401).json({ message: "Joriy parol noto'g'ri" })

    const hashed = await bcrypt.hash(newPassword, 12)
    await prisma.user.update({ where: { id: req.userId }, data: { password: hashed, mustChangePassword: false } })
    // Joriy sessiya saqlanadi (boshqa qurilmalardagi sessiyalar va API tokenlar
    // parol versiyasi o'zgargani uchun bekor bo'ladi)
    if (req.session) req.session.passwordHash = hashed
    res.json({ message: "Parol muvaffaqiyatli o'zgartirildi" })
  } catch (error) { next(error) }
})

// Current user profile info
router.get('/profile', protect, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: { id: true, fullName: true, email: true, role: true, avatar: true, isActive: true, createdAt: true }
    });
    if (!user) {
      return res.status(404).json({ message: 'Foydalanuvchi topilmadi' });
    }
    res.json({ user });
  } catch (error) {
    next(error);
  }
});

// Update profile info (fullName, avatar)
router.patch('/profile', protect, async (req, res, next) => {
  try {
    const { fullName, avatar } = req.body;
    const data = {};
    if (fullName !== undefined) {
      data.fullName = String(fullName).replace(/[<>"'`]/g, '').trim().slice(0, 100);
      if (!data.fullName) return res.status(400).json({ message: 'Ism bo\'sh bo\'lishi mumkin emas' });
    }
    if (avatar !== undefined) {
      // SECURITY: avatar <img src="..."> ga tushadi. Profil oynasi rasmni
      // data:image/...;base64 ko'rinishida yuboradi — faqat shu (rastr
      // formatlar, SVG emas, ~1.5 MB gacha), https:// yoki /uploads/ yo'li.
      const a = String(avatar || '').trim();
      const okData = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(a) && a.length <= 2 * 1024 * 1024;
      const okUrl = /^(https:\/\/[^\s"'<>]{1,500}|\/uploads\/[\w./-]{1,200})$/.test(a);
      if (a && !okData && !okUrl) {
        return res.status(400).json({ message: 'Avatar formati noto\'g\'ri (PNG/JPG/GIF/WEBP)' });
      }
      data.avatar = a || null;
    }

    const updatedUser = await prisma.user.update({
      where: { id: req.userId },
      data,
      select: { id: true, fullName: true, email: true, role: true, avatar: true, isActive: true, createdAt: true }
    });

    if (req.session && req.session.user) {
      req.session.user.fullName = updatedUser.fullName;
      req.session.user.avatar = updatedUser.avatar;
    }

    logAudit('PROFILE_UPDATE', `Profil yangilandi: ${updatedUser.fullName}`, updatedUser.id, updatedUser.email, req.ip);
    res.json({ message: 'Profil muvaffaqiyatli yangilandi', user: updatedUser });
  } catch (error) {
    next(error);
  }
});

// Current user
router.get('/me', protect, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.userId } })
    if (!user) {
      return res.status(404).json({ message: 'Foydalanuvchi topilmadi' })
    }
    res.json({ user: buildUserPayload(user) })
  } catch (error) {
    next(error)
  }
})

// SECURITY: ilgari bu yerda HTTP orqali ishlaydigan "emergency-reset"
// (GET ?token=..., kodga yozilgan zaxira parol bilan admin yaratardi) va
// "emergency-wipe" (bitta POST bilan BARCHA kompaniyalarning ma'lumotlarini,
// audit jurnali va sessiyalari bilan birga o'chirardi) endpoint'lari bor edi.
// Ular olib tashlandi — bunday amallar faqat serverga kirish huquqi bor
// odam tomonidan konsoldan bajariladi:
//   parolni tiklash:  node reset-password.js <email>
//   ma'lumotni tozalash: scripts/reset-data.js (himoyalangan, _guard.js)

module.exports = router

