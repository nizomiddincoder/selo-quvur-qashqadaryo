/**
 * ESKIZ.UZ SMS MIJOZI (har bir kompaniya — o'z hisobi bilan)
 * ═══════════════════════════════════════════════════════════════
 * Har bir tenant o'zining Eskiz kabinetini ulaydi: login (email + parol)
 * CompanySettings'da saqlanadi, Eskiz bergan token (~30 kun yashaydi)
 * keshlanadi. Har bir so'rovda qayta login qilinmasligi uchun token
 * muddati tugashiga 1 kundan ko'p qolgan bo'lsa shu token ishlatiladi;
 * Eskiz baribir 401 qaytarsa (token bekor qilingan, parol o'zgargan) —
 * BIR MARTA qayta login qilib, so'rov takrorlanadi.
 *
 * XAVFSIZLIK: token, parol va to'liq telefon raqami hech qachon logga
 * yozilmaydi (telefon — faqat ***1234). Xatolar foydalanuvchiga tushunarli
 * o'zbekcha matn bilan qaytariladi; Eskiz'ning xom javobi tashqariga
 * chiqarilmaydi (unda ham raqam/matn bo'lishi mumkin).
 *
 * API manzili ESKIZ_BASE_URL bilan almashtiriladi — testlar mahalliy
 * soxta (mock) Eskiz serveriga ulanadi, haqiqiy SMS ketmaydi.
 */
const prisma = require('../config/database');
const { normalizePhone } = require('../utils/phone');
const { maskPhone } = require('../utils/logSafe');

const DEFAULT_BASE = 'https://notify.eskiz.uz/api';
const TIMEOUT_MS = 15000;
const DEFAULT_SENDER = '4546';
const DAY_MS = 24 * 3600 * 1000;
// Eskiz tokeni ~30 kun yashaydi; biz 29 kun deb hisoblaymiz va oxirgi
// 1 kun ichida oldindan yangilaymiz — rassilka o'rtasida 401 olmaslik uchun.
const TOKEN_TTL_MS = 29 * DAY_MS;
const TOKEN_REFRESH_MARGIN_MS = DAY_MS;

function baseUrl() {
  return String(process.env.ESKIZ_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

/** Foydalanuvchiga ko'rsatiladigan xato. `code` — dastur ichida qaror qilish uchun. */
class EskizError extends Error {
  constructor(message, { code = 'provider', status = null, definitive = true } = {}) {
    super(message);
    this.name = 'EskizError';
    this.code = code;
    this.status = status;
    // definitive=false — so'rov Eskiz'ga yetib borgan-bormagani NOMA'LUM
    // (timeout, uzilish, 5xx). Bunday holatda xabarni qayta yuborish
    // xavfli: mijoz bitta SMS'ni ikki marta olishi mumkin.
    this.definitive = definitive;
  }
}

/**
 * Telefonni Eskiz formatiga (998XXXXXXXXX) keltiradi. Umumiy
 * normalizePhone() "+998..." qaytaradi, lekin u har qanday 9+ raqamli
 * qatorni ham O'zbekiston raqamiga aylantirib yuboradi — shuning uchun
 * oldin raqamlar soni tekshiriladi (aks holda tasodifiy uzun raqamning
 * oxirgi 9 xonasiga SMS ketardi).
 */
function toSmsPhone(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const digits = String(raw).replace(/\D/g, '');
  const okLen = digits.length === 9 ||
    (digits.length === 12 && digits.startsWith('998')) ||
    (digits.length === 11 && digits.startsWith('8'));
  if (!okLen) return null;
  const n = normalizePhone(String(raw));
  if (!n || !/^\+998\d{9}$/.test(n)) return null;
  return n.slice(1);
}

/** Eskiz javobidagi `message` maydonidan (satr yoki obyekt) matn yig'ish. */
function providerText(json) {
  if (!json || typeof json !== 'object') return '';
  const parts = [];
  const push = (v) => {
    if (!v) return;
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach(push);
    else if (typeof v === 'object') Object.values(v).forEach(push);
  };
  push(json.message);
  push(json.error);
  push(json.errors);
  return parts.join(' ').slice(0, 500);
}

/** Eskiz xatosini tushunarli o'zbekcha xabarga aylantirish. */
function friendlyError(status, json, context) {
  const raw = providerText(json).toLowerCase();
  if (/moderat|модерац|shablon|template|шаблон/.test(raw)) {
    return new EskizError(
      "SMS matni Eskiz'da tasdiqlanmagan (moderatsiya). Test akkauntdan faqat Eskiz test matnini yuborish mumkin — " +
      "haqiqiy matnni avval Eskiz kabinetida shablon sifatida tasdiqlating.",
      { code: 'moderation', status }
    );
  }
  if (/balan|баланс|insufficient|недостаточно|limit|лимит|mablag/.test(raw)) {
    return new EskizError("Eskiz hisobida mablag' (SMS limiti) yetarli emas — balansni to'ldiring.", { code: 'balance', status });
  }
  if (/nick|from|отправител|sender/.test(raw)) {
    return new EskizError("Jo'natuvchi nomi (sender) Eskiz'da tasdiqlanmagan. Sozlamalarda bo'sh qoldiring (4546) yoki Eskiz'dagi nomni yozing.", { code: 'sender', status });
  }
  if (status === 401 || status === 403) {
    return context === 'login'
      ? new EskizError("Eskiz login (email) yoki paroli noto'g'ri.", { code: 'auth', status })
      : new EskizError("Eskiz avtorizatsiyadan o'tmadi — sozlamalardagi login/parolni tekshiring.", { code: 'unauthorized', status });
  }
  if (status === 422 || status === 400) {
    return new EskizError("Eskiz so'rovni qabul qilmadi (telefon raqami yoki matn noto'g'ri).", { code: 'invalid', status });
  }
  if (status === 429) {
    return new EskizError("Eskiz juda ko'p so'rov deb rad etdi — birozdan keyin qayta urinib ko'ring.", { code: 'rate', status });
  }
  if (status >= 500) {
    return new EskizError("Eskiz serverida xatolik — birozdan keyin qayta urinib ko'ring.", { code: 'server', status, definitive: false });
  }
  return new EskizError(`Eskiz xatosi (HTTP ${status}).`, { code: 'provider', status });
}

/**
 * Eskiz'ga bitta HTTP so'rov. Formalar x-www-form-urlencoded (Eskiz
 * hujjatidagi form-data bilan bir xil qabul qilinadi), batch — JSON.
 */
async function request(path, { method = 'GET', token, form, json, context } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) if (v !== undefined && v !== null && v !== '') p.append(k, String(v));
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = p.toString();
  }
  let res;
  try {
    res = await fetch(baseUrl() + path, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new EskizError(
      timeout ? "Eskiz 15 soniya ichida javob bermadi." : "Eskiz serveriga ulanib bo'lmadi (internet yoki Eskiz ishlamayapti).",
      { code: timeout ? 'timeout' : 'network', definitive: false }
    );
  }
  const text = await res.text().catch(() => '');
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
  if (!res.ok) throw friendlyError(res.status, data, context);
  // Ba'zi Eskiz javoblari 200 bilan ham status: "error" qaytaradi
  if (data && typeof data === 'object' && typeof data.status === 'string' && /^(error|fail)/i.test(data.status)) {
    throw friendlyError(400, data, context);
  }
  return data || {};
}

// ── Token boshqaruvi ──────────────────────────────────────────────

async function loadSettings(tenantId) {
  return prisma.companySettings.findFirst({
    where: { tenantId },
    select: { id: true, eskizEmail: true, eskizPassword: true, eskizToken: true, eskizTokenExpiresAt: true, eskizSender: true }
  });
}

/** Login — saqlamasdan token qaytaradi. */
async function login(email, password) {
  const data = await request('/auth/login', { method: 'POST', form: { email, password }, context: 'login' });
  const token = (data && data.data && data.data.token) || data.token;
  if (!token || typeof token !== 'string') {
    throw new EskizError("Eskiz login javobida token yo'q — login/parolni tekshiring.", { code: 'auth' });
  }
  return token;
}

// Bir tenant uchun bir vaqtda faqat bitta login (rassilka + test SMS bir
// paytda kelsa, ikki marta login qilib, bir-birining tokenini bekor qilmasin).
const loginInFlight = new Map();

/**
 * Amaldagi tokenni qaytaradi; kerak bo'lsa login qilib, bazaga yozadi.
 * @param {number} tenantId
 * @param {{force?: boolean}} [opts] force — keshni e'tiborsiz qoldirish (401 dan keyin)
 */
async function getToken(tenantId, { force = false } = {}) {
  const s = await loadSettings(tenantId);
  if (!s || !s.eskizEmail || !s.eskizPassword) {
    throw new EskizError("Eskiz ulanmagan — SMS rassilka → Sozlamalar bo'limida Eskiz login va parolini kiriting.", { code: 'not_configured' });
  }
  const exp = s.eskizTokenExpiresAt ? new Date(s.eskizTokenExpiresAt).getTime() : 0;
  if (!force && s.eskizToken && exp - Date.now() > TOKEN_REFRESH_MARGIN_MS) return s.eskizToken;

  if (loginInFlight.has(tenantId)) return loginInFlight.get(tenantId);
  const p = (async () => {
    try {
      const token = await login(s.eskizEmail, s.eskizPassword);
      await prisma.companySettings.update({
        where: { id: s.id },
        data: { eskizToken: token, eskizTokenExpiresAt: new Date(Date.now() + TOKEN_TTL_MS) }
      });
      return token;
    } catch (e) {
      if (e instanceof EskizError && e.code === 'auth') {
        // Noto'g'ri login — eski tokenni ham tozalaymiz, "ulangan" deb ko'rinmasin
        await prisma.companySettings.update({ where: { id: s.id }, data: { eskizToken: null, eskizTokenExpiresAt: null } }).catch(() => {});
      }
      console.warn(`[Eskiz] tenant ${tenantId}: login muvaffaqiyatsiz (${e.code || 'xato'})`);
      throw e;
    } finally {
      loginInFlight.delete(tenantId);
    }
  })();
  loginInFlight.set(tenantId, p);
  return p;
}

/** Token bilan so'rov; 401 bo'lsa bir marta qayta login qilib takrorlaydi. */
async function withToken(tenantId, fn) {
  const token = await getToken(tenantId);
  try {
    return await fn(token);
  } catch (e) {
    if (e instanceof EskizError && e.status === 401) {
      const fresh = await getToken(tenantId, { force: true });
      return fn(fresh);
    }
    throw e;
  }
}

async function senderFor(tenantId) {
  const s = await loadSettings(tenantId);
  return (s && s.eskizSender) || DEFAULT_SENDER;
}

// ── Yuborish ──────────────────────────────────────────────────────

/**
 * Bitta SMS. @returns {Promise<{id: string|null, status: string|null}>}
 */
async function sendSms(tenantId, { phone, text, callbackUrl }) {
  const to = toSmsPhone(phone);
  if (!to) throw new EskizError("Telefon raqami noto'g'ri (998XXXXXXXXX ko'rinishida bo'lishi kerak).", { code: 'invalid_phone' });
  const from = await senderFor(tenantId);
  try {
    const data = await withToken(tenantId, (token) => request('/message/sms/send', {
      method: 'POST', token,
      form: { mobile_phone: to, message: text, from, callback_url: callbackUrl || undefined }
    }));
    const id = data.id !== undefined && data.id !== null ? String(data.id)
      : (data.data && data.data.id !== undefined ? String(data.data.id) : null);
    return { id, status: typeof data.status === 'string' ? data.status : null };
  } catch (e) {
    console.warn(`[Eskiz] tenant ${tenantId}: SMS ${maskPhone(to)} yuborilmadi (${e.code || 'xato'}${e.status ? ' ' + e.status : ''})`);
    throw e;
  }
}

/**
 * Bir nechta SMS bitta so'rovda. Eskiz har bir xabar uchun alohida ID
 * qaytarmaydi — yetkazilganlik callback'lari bizning user_sms_id bilan
 * keladi, shuning uchun chaqiruvchi user_sms_id'ni o'zi beradi va saqlaydi.
 * @param {Array<{user_sms_id: string, to: string, text: string}>} messages
 */
async function sendBatch(tenantId, { messages, dispatchId, callbackUrl }) {
  const from = await senderFor(tenantId);
  const payload = {
    // Eskiz namunalarida `to` raqam sifatida beriladi (998901234567 — xavfsiz butun son)
    messages: messages.map(m => ({ user_sms_id: m.user_sms_id, to: Number(m.to), text: m.text })),
    from,
    dispatch_id: dispatchId
  };
  if (callbackUrl) payload.callback_url = callbackUrl;
  try {
    return await withToken(tenantId, (token) => request('/message/sms/send-batch', { method: 'POST', token, json: payload }));
  } catch (e) {
    console.warn(`[Eskiz] tenant ${tenantId}: batch (${messages.length} ta) yuborilmadi (${e.code || 'xato'}${e.status ? ' ' + e.status : ''})`);
    throw e;
  }
}

/** Balans (so'm yoki SMS limiti). Olinmasa null — bu ixtiyoriy ma'lumot. */
async function getBalance(tenantId) {
  try {
    return await withToken(tenantId, async (token) => {
      for (const path of ['/user/get-limit', '/auth/user']) {
        try {
          const d = await request(path, { token });
          const b = (d && d.data && d.data.balance !== undefined) ? d.data.balance : d && d.balance;
          if (b !== undefined && b !== null && !Number.isNaN(Number(b))) return Number(b);
        } catch (e) {
          if (e.status === 401) throw e;
        }
      }
      return null;
    });
  } catch (_) {
    return null;
  }
}

/**
 * Eskiz callback holatini ichki holatga aylantirish.
 * @returns {'delivered'|'failed'|null} null — oraliq holat (e'tiborsiz qoldiriladi)
 */
function mapDeliveryStatus(status) {
  const s = String(status || '').trim().toUpperCase();
  if (!s) return null;
  if (s === 'DELIVRD' || s === 'DELIVERED') return 'delivered';
  if (['UNDELIV', 'UNDELIVERED', 'UNDELIVERABLE', 'EXPIRED', 'REJECTD', 'REJECTED', 'DELETED',
    'NACK', 'FAILED', 'ERROR', 'CANCELED', 'CANCELLED'].includes(s)) return 'failed';
  return null;
}

module.exports = {
  DEFAULT_SENDER,
  EskizError,
  toSmsPhone,
  login,
  getToken,
  sendSms,
  sendBatch,
  getBalance,
  mapDeliveryStatus
};
