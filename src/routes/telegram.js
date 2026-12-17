const express = require('express');
const router = express.Router();
const { protect, requireRole, requireSection, requirePermission } = require('../middleware/auth');
const prisma = require('../config/database');
const { sendServerError } = require('../utils/response');
const { seal } = require('../utils/secretBox');
const { logAudit } = require('../middleware/auditLog');
const tg = require('../services/telegramMtproto');

// Telegram profilni ulash jarayonlari (kod/parol kutilmoqda) — xotirada.
//
// Kalit = tenantId: bir kompaniyada bir vaqtda BITTA ulash jarayoni.
// Ilgari kalit tenantId + telefon edi va verify-code telefonni qayta
// yuborib jarayonni qidirardi: raqam formati biroz farq qilsa (bo'shliq,
// "+" yo'q, maydon o'zgargan) jarayon "topilmasdi" va foydalanuvchi
// Telegram'ga umuman yetib bormasdan "Avval kod yuborish so'rovini
// boshlang" xatosini olardi.
//
// SECURITY: send-code tasodifiy loginId (128 bit) qaytaradi; verify-code
// va verify-password faqat shu loginId VA jarayonni boshlagan admin
// (userId) bilan ishlaydi — boshqa admin yoki boshqa kompaniya birovning
// boshlagan ulanishini yakunlab, uning Telegram akkauntini egallay olmaydi.
// 10 daqiqada eskiradi; yopilganda MTProto ulanishi to'liq to'xtatiladi.
const crypto = require('crypto');
const activeLogins = new Map(); // tenantId -> login holati
const LOGIN_TTL_MS = 10 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [tenantId, l] of activeLogins) {
    if (now - l.createdAt > LOGIN_TTL_MS) closeLogin(tenantId, l);
  }
}, 60 * 1000).unref();

/**
 * GET /api/telegram/status
 */
router.get('/status', protect, requireSection('telegram'), async (req, res) => {
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    // Faqat sessiya bo'lsa "ulangan" (ilgari telefon raqam qolsa ham shunday
    // deyilardi — sessiya Telegram'da bekor qilingandan keyin ham).
    const isConnected = !!settings?.telegramSessionString;
    const isAdmin = req.user.role === 'admin';
    return res.json({
      connected: isConnected,
      live: isConnected && tg.isLive(req.user.tenantId),
      phone: settings?.telegramPhone ? (isAdmin ? settings.telegramPhone : maskPhone(settings.telegramPhone)) : null,
      message: isConnected ? "Telegram muvaffaqiyatli ulangan" : "Telegram ulanmagan"
    });
  } catch (err) {
    return res.json({ connected: false, message: 'Status aniqlanmadi' });
  }
});

// /clients va /messages/:clientId — src/routes/telegramChat.js da (bu yerdagi
// nusxa bir xil yo'lda OLDIN mount qilingani uchun uni soyalab, limit'siz va
// `createdAt` tartibida qaytarardi — audit I-17).

// Yuborish (/messages), mijozni tahrirlash (/update-client) va fayl yuklash
// (/upload-base64) — src/routes/telegramChat.js da (haqiqiy Umnico/Wazzup
// yuborish). Ilgari shu yerda bir xil yo'llardagi DEMO nusxalar bor edi va
// ular birinchi ulangani uchun haqiqiy handler'larni yashirib qo'yardi:
// xabar mijozga umuman yuborilmasdi, fayl biriktirish ishlamasdi.

// ═══════════════════════════════════════════════════════════════
//  PROFILNI ULASH: send-code → verify-code → (2FA bo'lsa) verify-password
// ═══════════════════════════════════════════════════════════════

const PHONE_RE = /^\+?\d{9,15}$/;
const API_HASH_RE = /^[a-f0-9]{32}$/i;
const MAX_CODE_ATTEMPTS = 5;

// Kod so'rash limiti: kompaniya bo'yicha soatiga 5 ta. Telegram o'zi ham
// cheklaydi (FLOOD_WAIT), lekin bizning limit akkauntni bloklanishdan va
// serverni ochiq MTProto ulanishlari bilan to'ldirishdan oldinroq saqlaydi.
const SEND_CODE_LIMIT = 5;
const SEND_CODE_WINDOW_MS = 60 * 60 * 1000;
const sendCodeHits = new Map(); // tenantId -> [vaqtlar]
function sendCodeAllowed(tenantId) {
  const now = Date.now();
  const hits = (sendCodeHits.get(tenantId) || []).filter(t => now - t < SEND_CODE_WINDOW_MS);
  if (hits.length >= SEND_CODE_LIMIT) { sendCodeHits.set(tenantId, hits); return false; }
  hits.push(now);
  sendCodeHits.set(tenantId, hits);
  return true;
}

// "+998 (90) 123-45-67" → "+998901234567"; "998901234567" → "+998901234567"
const cleanPhoneOf = (v) => {
  const d = typeof v === 'string' ? v.trim().replace(/[\s().-]/g, '') : '';
  return d && /^\d/.test(d) ? '+' + d : d;
};
// Kod nusxalanganda qo'shilgan bo'shliq/chiziqcha olib tashlanadi
const cleanCodeOf = (v) => {
  if (typeof v !== 'string') return '';
  const digits = v.replace(/[\s-]/g, '');
  // Raqamli kod — bo'shliqsiz; so'z/ibora ko'rinishidagi kod (SmsWord/SmsPhrase) — o'zidek
  return /^\d+$/.test(digits) ? digits : v.trim();
};

// ── Kod qaysi yo'l bilan yuborilgani ──
// gramJS'ning client.sendCode() faqat "ilovagami-yo'qmi" ni qaytaradi va
// shu sababli email/Firebase/Fragment holatlarida ham "SMS yuborildi"
// deyilardi — foydalanuvchi kelmaydigan SMS'ni kutib qolardi. Endi
// Telegram'ning to'liq javobi (auth.SentCode) olinadi.
async function requestCode(client, phone, apiId, apiHash) {
  const { Api } = require('telegram');
  const call = () => client.invoke(new Api.auth.SendCode({
    phoneNumber: phone, apiId, apiHash, settings: new Api.CodeSettings({})
  }));
  let sent;
  try { sent = await call(); } catch (e) {
    if (tg.errCode(e).includes('AUTH_RESTART')) sent = await call(); else throw e;
  }
  if (sent instanceof Api.auth.SentCodeSuccess) throw new Error('Telegram kodsiz kirishni qaytardi — qayta urinib ko\'ring');
  return sent;
}

async function resendCode(client, phone, phoneCodeHash) {
  const { Api } = require('telegram');
  const sent = await client.invoke(new Api.auth.ResendCode({ phoneNumber: phone, phoneCodeHash }));
  if (sent instanceof Api.auth.SentCodeSuccess) throw new Error('Telegram kodsiz kirishni qaytardi — qayta urinib ko\'ring');
  return sent;
}

const CODE_TYPE_NAMES = {
  'auth.CodeTypeSms': 'sms', 'auth.CodeTypeCall': 'call', 'auth.CodeTypeFlashCall': 'flash_call',
  'auth.CodeTypeMissedCall': 'missed_call', 'auth.CodeTypeFragmentSms': 'fragment'
};

function describeSentCode(sent, phone) {
  const t = sent && sent.type;
  const cls = (t && t.className) || '';
  const next = sent && sent.nextType ? (CODE_TYPE_NAMES[sent.nextType.className] || sent.nextType.className) : null;
  const resendAfter = Number(sent && sent.timeout) || 0;
  const base = { next, resendAfter, canResend: !!next, usable: true };
  switch (cls) {
    case 'auth.SentCodeTypeApp':
      return { ...base, via: 'app', message: "Kod SMS bilan EMAS — telefoningizdagi Telegram ilovasiga keldi: ko'k belgili rasmiy \"Telegram\" chatini oching (Telegram ochiq bo'lgan boshqa qurilmalarda ham ko'rinadi)." };
    case 'auth.SentCodeTypeSms':
    case 'auth.SentCodeTypeSmsWord':
    case 'auth.SentCodeTypeSmsPhrase':
      return { ...base, via: 'sms', message: `Kod SMS orqali ${phone} raqamiga yuborildi.` };
    case 'auth.SentCodeTypeCall':
      return { ...base, via: 'call', message: `${phone} raqamiga qo'ng'iroq keladi — kodni ovoz bilan aytib beradi.` };
    case 'auth.SentCodeTypeFlashCall':
    case 'auth.SentCodeTypeMissedCall':
      return { ...base, via: 'missed_call', message: `${phone} raqamiga qisqa qo'ng'iroq keladi — kod qo'ng'iroq qilgan raqamning oxirgi ${t.length || 5} ta raqami.` };
    case 'auth.SentCodeTypeEmailCode':
      return { ...base, via: 'email', message: `Kod Telegram'ga bog'langan elektron pochtaga yuborildi (${t.emailPattern || 'email'}).` };
    case 'auth.SentCodeTypeFragmentSms':
      return { ...base, via: 'fragment', message: 'Bu Fragment (anonim) raqam — kod fragment.com dagi hisobingizga keladi.' };
    case 'auth.SentCodeTypeSetUpEmailRequired':
      return { ...base, via: 'setup_email', usable: false, message: "Telegram bu kirish uchun avval LOGIN EMAIL o'rnatishni talab qilyapti. Telefoningizdagi Telegram'da: Sozlamalar → Maxfiylik va xavfsizlik → Login email — emailni qo'shing, keyin bu yerda \"Kod yuborish\" ni qayta bosing." };
    case 'auth.SentCodeTypeFirebaseSms':
      return { ...base, via: 'firebase', usable: false, message: "Telegram bu raqam uchun faqat rasmiy ilova orqali tasdiqlashni ruxsat beryapti (Firebase). 1-2 soatdan keyin qayta urinib ko'ring yoki boshqa raqam ishlating." };
    default:
      return { ...base, via: cls || 'unknown', message: "Kod yuborildi — telefoningizdagi Telegram ilovasidagi \"Telegram\" chatini va SMS'larni tekshiring." };
  }
}

// Telegram xato kodlari → foydalanuvchiga tushunarli matn. Xom xato
// matni (ichki tafsilotlar) brauzerga qaytarilmaydi.
function telegramErrorMessage(e, fallback) {
  const c = tg.errCode(e);
  const flood = c.match(/FLOOD_WAIT_(\d+)/);
  if (flood) return `Telegram cheklov qo'ydi: ${flood[1]} soniyadan keyin urinib ko'ring`;
  const map = {
    PHONE_NUMBER_INVALID: "Telefon raqam noto'g'ri",
    PHONE_NUMBER_BANNED: 'Bu raqam Telegramda bloklangan',
    PHONE_NUMBER_UNOCCUPIED: "Bu raqamda Telegram akkaunt yo'q",
    API_ID_INVALID: "API ID yoki API Hash noto'g'ri (my.telegram.org dan tekshiring)",
    API_ID_PUBLISHED_FLOOD: "Bu API ID bloklangan — my.telegram.org dan yangisini oling",
    PHONE_CODE_INVALID: "Tasdiqlash kodi noto'g'ri",
    PHONE_CODE_EXPIRED: "Kod eskirgan — qaytadan kod so'rang",
    PHONE_CODE_EMPTY: 'Tasdiqlash kodini kiriting',
    PHONE_CODE_HASH_EMPTY: "Kod eskirgan — qaytadan kod so'rang",
    SIGN_IN_FAILED: "Telegram kirishni rad etdi — qaytadan kod so'rang",
    PHONE_NUMBER_FLOOD: "Bu raqamga juda ko'p kod so'raldi — birozdan keyin urinib ko'ring",
    SEND_CODE_UNAVAILABLE: "Telegram boshqa yuborish usulini taklif qilmayapti — kodni Telegram ilovasidagi \"Telegram\" chatidan qidiring",
    PASSWORD_HASH_INVALID: "2 bosqichli tekshiruv paroli noto'g'ri",
    SRP_ID_INVALID: "Parol tekshiruvi eskirdi — qaytadan urinib ko'ring"
  };
  for (const k of Object.keys(map)) if (c.includes(k)) return map[k];
  return fallback;
}

/**
 * Ulash jarayonini yopadi. `expected` berilsa — faqat aynan shu jarayon
 * hali joyida bo'lsa (parallel yangi send-code'ni o'chirib yubormaslik uchun).
 * Klient destroy() qilinadi: disconnect() gramJS'ning yangilanish siklini
 * to'xtatmaydi — yopilgan ulanish har ~40 soniyada "Error: TIMEOUT" yozib,
 * xotirada abadiy qolib ketardi.
 */
async function closeLogin(tenantId, expected) {
  const l = activeLogins.get(tenantId);
  if (!l || (expected && l !== expected)) return;
  activeLogins.delete(tenantId);
  await tg.destroyClient(l.client);
}

// Muvaffaqiyatli kirishdan keyin: sessiyani SHIFRLAB saqlash va chatni ishga tushirish
async function finishLogin(req, loginData) {
  const sessionString = loginData.client.session.save();
  await closeLogin(req.user.tenantId, loginData);

  const tenantId = req.user.tenantId;
  const data = {
    telegramSessionString: seal(sessionString, tg.sealContext(tenantId, 'session')),
    telegramPhone: loginData.phone,
    telegramApiId: String(loginData.apiId),
    telegramApiHash: seal(loginData.apiHash, tg.sealContext(tenantId, 'apiHash'))
  };
  await tg.stop(tenantId); // eski ulanish bo'lsa yopiladi
  // Ilgari sozlamalar qatori yo'q bo'lsa sessiya JIMGINA saqlanmasdi,
  // foydalanuvchiga esa "ulandi" deyilardi.
  await prisma.companySettings.upsert({ where: { tenantId }, update: data, create: { tenantId, ...data } });

  logAudit('TELEGRAM_ACCOUNT_CONNECTED', `Telegram profil ulandi: ${maskPhone(loginData.phone)}`, req.user.id, req.user.email, req.ip);
  tg.start(tenantId).catch(() => {});
}

const maskPhone = (p) => String(p || '').replace(/^(\+?\d{3})\d+(\d{2})$/, '$1*****$2');

/**
 * POST /api/telegram/send-code
 */
router.post('/send-code', protect, requireRole('admin'), requireSection('telegram'), async (req, res) => {
  const tenantId = req.user.tenantId;
  const { apiId, apiHash } = req.body || {};
  const cleanPhone = cleanPhoneOf(req.body && req.body.phone);
  const cleanApiId = Number(apiId);
  const cleanApiHash = typeof apiHash === 'string' ? apiHash.trim() : '';

  if (!cleanPhone || !apiId || !cleanApiHash) {
    return res.status(400).json({ message: "Barcha maydonlarni to'ldiring (Telefon, API ID, API Hash)" });
  }
  if (!PHONE_RE.test(cleanPhone)) return res.status(400).json({ message: "Telefon raqam formati noto'g'ri (masalan +998901234567)" });
  if (!Number.isInteger(cleanApiId) || cleanApiId <= 0 || cleanApiId > 2147483647) {
    return res.status(400).json({ message: "API ID faqat raqamlardan iborat bo'lishi kerak" });
  }
  if (!API_HASH_RE.test(cleanApiHash)) return res.status(400).json({ message: "API Hash 32 belgili (0-9, a-f) bo'lishi kerak" });
  if (!sendCodeAllowed(tenantId)) {
    return res.status(429).json({ message: "Kod juda ko'p so'raldi — 1 soatdan keyin qayta urinib ko'ring" });
  }

  // Shu kompaniyaning avvalgi (tugallanmagan) jarayoni yopiladi —
  // bir vaqtda bitta ochiq MTProto login ulanishi.
  await closeLogin(tenantId);

  const client = tg.newClient('', cleanApiId, cleanApiHash);
  try {
    if ((await tg.withTimeout(client.connect().then(() => 'ok'), 20000, 'timeout')) !== 'ok') {
      throw new Error("Telegram serverlariga ulanib bo'lmadi");
    }
    let sent = await requestCode(client, cleanPhone, cleanApiId, cleanApiHash);
    // Firebase SMS tekshiruvini faqat rasmiy ilova bajara oladi — server
    // uchun darhol keyingi usulni (odatda oddiy SMS) so'raymiz
    if (sent.type && sent.type.className === 'auth.SentCodeTypeFirebaseSms' && sent.nextType) {
      sent = await resendCode(client, cleanPhone, sent.phoneCodeHash);
    }
    const info = describeSentCode(sent, cleanPhone);
    console.log(`[Telegram login] Tenant ${tenantId}: kod so'raldi — usul=${info.via}, keyingi=${info.next || 'yoq'}, kutish=${info.resendAfter || 0}s`);
    if (!info.usable) {
      await tg.destroyClient(client);
      return res.status(400).json({ message: info.message, via: info.via });
    }
    const loginId = crypto.randomBytes(16).toString('hex');
    activeLogins.set(tenantId, {
      loginId, userId: req.user.id, createdAt: Date.now(), client, phoneCodeHash: sent.phoneCodeHash,
      phone: cleanPhone, apiId: cleanApiId, apiHash: cleanApiHash, attempts: 0, resends: 0, needPassword: false
    });
    res.json({ success: true, loginId, via: info.via, message: info.message, canResend: info.canResend, resendAfter: info.resendAfter });
  } catch (err) {
    await tg.destroyClient(client);
    console.error('[Telegram send-code error]:', tg.errCode(err));
    res.status(400).json({ message: telegramErrorMessage(err, 'Kod yuborishda xatolik yuz berdi') });
  }
});

/**
 * POST /api/telegram/resend-code — kod kelmasa boshqa usul bilan (SMS,
 * qo'ng'iroq) qayta yuborish. Telegram o'zi qaysi usul keyingi ekanini
 * belgilaydi (nextType); bizda jarayon boshiga ko'pi bilan 3 marta.
 */
router.post('/resend-code', protect, requireRole('admin'), requireSection('telegram'), async (req, res) => {
  const loginData = getLogin(req, res);
  if (!loginData) return;
  loginData.attempts--; // qayta yuborish kod taxmin qilish urinishi emas
  if (++loginData.resends > 3) {
    return res.status(429).json({ message: "Qayta yuborish limiti tugadi — birozdan keyin \"Kod yuborish\" ni qayta bosing" });
  }
  try {
    const sent = await resendCode(loginData.client, loginData.phone, loginData.phoneCodeHash);
    loginData.phoneCodeHash = sent.phoneCodeHash;
    const info = describeSentCode(sent, loginData.phone);
    console.log(`[Telegram login] Tenant ${req.user.tenantId}: kod qayta yuborildi — usul=${info.via}, keyingi=${info.next || 'yoq'}`);
    if (!info.usable) {
      await closeLogin(req.user.tenantId, loginData);
      return res.status(400).json({ message: info.message, via: info.via, restart: true });
    }
    res.json({ success: true, via: info.via, message: info.message, canResend: info.canResend, resendAfter: info.resendAfter });
  } catch (err) {
    const c = tg.errCode(err);
    console.error('[Telegram resend-code error]:', c);
    const restart = /PHONE_CODE_EXPIRED|PHONE_CODE_HASH_EMPTY|SEND_CODE_UNAVAILABLE/.test(c);
    if (restart) await closeLogin(req.user.tenantId, loginData);
    const msg = /SEND_CODE_UNAVAILABLE/.test(c)
      ? "Telegram boshqa usul taklif qilmayapti — kodni telefoningizdagi Telegram ilovasidagi \"Telegram\" chatidan qidiring yoki keyinroq qayta urinib ko'ring"
      : telegramErrorMessage(err, 'Kodni qayta yuborib bo\'lmadi');
    res.status(400).json({ message: msg, restart });
  }
});

/**
 * Davom etayotgan jarayonni loginId bo'yicha oladi. Topilmasa sababini
 * logga yozadi (ilgari jim 400 qaytardi — nosozlikni topib bo'lmasdi).
 */
function getLogin(req, res) {
  const tenantId = req.user.tenantId;
  const loginId = typeof req.body?.loginId === 'string' ? req.body.loginId : '';
  const l = activeLogins.get(tenantId);
  let reason = null;
  if (!l) reason = "jarayon yo'q (server qayta ishga tushgan yoki muddati o'tgan)";
  else if (Date.now() - l.createdAt > LOGIN_TTL_MS) reason = 'muddati tugagan';
  else if (!loginId || loginId.length !== l.loginId.length ||
           !crypto.timingSafeEqual(Buffer.from(loginId), Buffer.from(l.loginId))) reason = 'loginId mos emas (yangi kod so\'ralgan)';
  else if (l.userId !== req.user.id) reason = 'boshqa foydalanuvchi boshlagan';

  if (reason) {
    console.warn(`[Telegram login] Tenant ${tenantId}: ${req.path} rad etildi — ${reason}`);
    if (l && reason === 'muddati tugagan') closeLogin(tenantId, l);
    res.status(400).json({ message: "Ulash jarayoni topilmadi yoki eskirgan — \"Kod yuborish\" ni qayta bosing", restart: true });
    return null;
  }
  // Kodni/parolni cheksiz taxmin qilib bo'lmasin
  if (++l.attempts > MAX_CODE_ATTEMPTS) {
    closeLogin(tenantId, l);
    res.status(429).json({ message: "Urinishlar soni tugadi — qaytadan kod so'rang", restart: true });
    return null;
  }
  return l;
}

/**
 * POST /api/telegram/verify-code
 */
router.post('/verify-code', protect, requireRole('admin'), requireSection('telegram'), async (req, res) => {
  const code = cleanCodeOf(req.body?.code);
  if (!code || code.length > 16) return res.status(400).json({ message: 'Tasdiqlash kodini kiriting' });
  const loginData = getLogin(req, res);
  if (!loginData) return;

  try {
    const { Api } = require('telegram');
    await loginData.client.invoke(new Api.auth.SignIn({
      phoneNumber: loginData.phone,
      phoneCodeHash: loginData.phoneCodeHash,
      phoneCode: code
    }));
    await finishLogin(req, loginData);
    res.json({ success: true, message: "Telegram profil ulandi — shaxsiy xabarlar endi CRM chatiga tushadi." });
  } catch (err) {
    const c = tg.errCode(err);
    if (c.includes('SESSION_PASSWORD_NEEDED')) {
      loginData.needPassword = true;
      loginData.attempts = 0;
      return res.json({ success: false, needPassword: true, message: "Profilda 2 bosqichli tekshiruv yoqilgan — Telegram parolini kiriting" });
    }
    console.error('[Telegram verify-code error]:', c);
    // Kod eskirgan/bekor bo'lsa jarayonni davom ettirib bo'lmaydi
    const restart = /PHONE_CODE_EXPIRED|PHONE_CODE_HASH_EMPTY|SIGN_IN_FAILED/.test(c);
    if (restart) await closeLogin(req.user.tenantId, loginData);
    res.status(400).json({ message: telegramErrorMessage(err, 'Kodni tasdiqlashda xatolik yuz berdi'), restart });
  }
});

/**
 * POST /api/telegram/verify-password — 2 bosqichli tekshiruv (cloud password).
 * Parol HECH QAYERDA saqlanmaydi va loglanmaydi: undan faqat SRP isboti
 * hisoblanib Telegram'ga yuboriladi (parolning o'zi tarmoqqa chiqmaydi).
 */
router.post('/verify-password', protect, requireRole('admin'), requireSection('telegram'), async (req, res) => {
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password || password.length > 256) return res.status(400).json({ message: 'Parolni kiriting' });
  const loginData = getLogin(req, res);
  if (!loginData) return;
  if (!loginData.needPassword) return res.status(400).json({ message: 'Avval tasdiqlash kodini kiriting' });

  try {
    const { Api } = require('telegram');
    const { computeCheck } = require('telegram/Password');
    const pwd = await loginData.client.invoke(new Api.account.GetPassword());
    const check = await computeCheck(pwd, password);
    await loginData.client.invoke(new Api.auth.CheckPassword({ password: check }));
    await finishLogin(req, loginData);
    res.json({ success: true, message: "Telegram profil ulandi — shaxsiy xabarlar endi CRM chatiga tushadi." });
  } catch (err) {
    console.error('[Telegram verify-password error]:', tg.errCode(err));
    res.status(400).json({ message: telegramErrorMessage(err, 'Parolni tekshirishda xatolik yuz berdi') });
  }
});

/**
 * POST /api/telegram/disconnect — CRM'dan uzish sessiyani Telegram
 * tomonida ham bekor qiladi (Telegram → Qurilmalar ro'yxatidan o'chadi).
 */
router.post('/disconnect', protect, requireRole('admin'), requireSection('telegram'), async (req, res) => {
  try {
    await tg.stop(req.user.tenantId, { logout: true });
    await prisma.companySettings.updateMany({
      where: { tenantId: req.user.tenantId },
      data: { telegramSessionString: null, telegramPhone: null, telegramApiId: null, telegramApiHash: null }
    });
    logAudit('TELEGRAM_ACCOUNT_DISCONNECTED', 'Telegram profil uzildi', req.user.id, req.user.email, req.ip);
    res.json({ success: true, message: "Telegram akkaunti muvaffaqiyatli uzildi." });
  } catch (err) {
    sendServerError(res, err);
  }
});

router.__describeSentCode = describeSentCode; // testlar uchun
module.exports = router;
