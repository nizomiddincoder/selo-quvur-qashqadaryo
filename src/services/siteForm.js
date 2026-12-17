// ═══════════════════════════════════════════════════════════════════
//  SAYT FORMASI — saytdagi "Ariza qoldiring" formasidan lead qabul qilish
//
//  Manzil: POST /api/webhook/site/<siteFormKey>
//
//  • Kalit asosiy webhookToken'dan ALOHIDA: u sayt kodida hammaga ko'rinadi,
//    shuning uchun faqat lead yuborishga yaraydi (1C, ATS, SMS va h.k.
//    webhook'lariga kira olmaydi) va bir bosishda yangilanadi.
//  • Ruxsat etilgan domenlar (ixtiyoriy): ro'yxat bo'lsa, faqat o'sha
//    saytlardan (Origin/Referer) kelgan ariza qabul qilinadi.
//  • Spam: yashirin "_gotcha" maydoni (bot to'ldiradi, odam ko'rmaydi),
//    IP bo'yicha tezlik chegarasi (marshrutda), telefon majburiy.
//  • Har qanday forma ishlaydi: oddiy HTML <form>, fetch/JSON, Tilda va
//    boshqa konstruktorlar webhook'i. Maydon nomlari erkin (name/ism,
//    phone/telefon...) — leadService.parseLeadPayload o'zi topadi.
// ═══════════════════════════════════════════════════════════════════
const crypto = require('crypto');
const prisma = require('../config/database');

const MAX_FIELDS = 40;
const MAX_KEY_LEN = 60;
const MAX_VAL_LEN = 1000;
const MAX_DOMAINS = 20;
// Brauzer/konstruktor qo'shadigan texnik maydonlar — lead ma'lumoti emas.
// "source" ham olib tashlanadi: manba doim "Sayt", va tashqaridan
// source=TEST yuborib test-lead rejimini yoqib bo'lmasin.
const DROP_KEYS = new Set([
  'source', 'source_type', 'submit', 'csrf', 'g-recaptcha-response', 'h-captcha-response',
  'cf-turnstile-response', 'formservices', 'tildaspec-cookie', 'tildaspec-referer',
  'tildaspec-formid', 'tildaspec-formskey', 'tildaspec-version-lib', 'tildaspec-pageid',
  'tildaspec-projectid', 'tildaspec-lang', 'tildaspec-fp'
]);
// UTM teglari kartochkada o'qiladigan nom bilan (leadService "campaign",
// "source" kabi kalitlarni texnik deb tashlaydi — shuning uchun nomlanadi)
const UTM_LABELS = {
  utm_source: 'UTM manba', utm_medium: 'UTM kanal', utm_campaign: 'UTM kampaniya',
  utm_content: 'UTM kontent', utm_term: "UTM kalit so'z"
};
// "manzil"/"sahifa" so'zlari bo'lmasin: leadService ularni shahar yoki
// texnik maydon deb oladi (URL mijoz manziliga yozilib qolardi)
const PAGE_LABEL = 'Sayt sahifasi';

class SiteFormError extends Error {
  constructor(message, status = 400) { super(message); this.statusCode = status; }
}

function newKey() {
  return 'sf_' + crypto.randomBytes(18).toString('base64url');
}

// ── Domenlar ────────────────────────────────────────────────────────
// "https://www.Selo.uz/aloqa" → "selo.uz". Noto'g'ri qiymat → null.
function normalizeHost(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (!/^[a-z]+:\/\//.test(s)) s = 'http://' + s;
  let host;
  try { host = new URL(s).hostname; } catch (_) { return null; }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!/^[a-z0-9.-]+$/.test(host) || (!host.includes('.') && host !== 'localhost')) return null;
  return host;
}

/** Sozlamadagi matn → toza domenlar ro'yxati; noto'g'ri yozuv → xato. */
function parseDomains(input) {
  const parts = (Array.isArray(input) ? input : String(input || '').split(/[\s,;]+/))
    .map(x => String(x).trim()).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const h = normalizeHost(p);
    if (!h) throw new SiteFormError(`Domen noto'g'ri: ${p.slice(0, 80)}`);
    if (!out.includes(h)) out.push(h);
  }
  if (out.length > MAX_DOMAINS) throw new SiteFormError(`Ko'pi bilan ${MAX_DOMAINS} ta domen`);
  return out;
}

function domainsOf(settings) {
  try { return parseDomains(settings && settings.siteFormDomains); } catch (_) { return []; }
}

// So'rov qaysi saytdan kelgan: avval Origin, bo'lmasa Referer
function requestHost(req) {
  return normalizeHost(req.get('origin')) || normalizeHost(req.get('referer'));
}

function hostAllowed(host, domains) {
  if (!domains.length) return true;
  if (!host) return false;
  return domains.some(d => host === d || host.endsWith('.' + d));
}

// ── Kalit ───────────────────────────────────────────────────────────
async function settingsRow(tenantId) {
  return prisma.companySettings.findFirst({ where: { tenantId }, orderBy: { id: 'asc' } });
}

/** Admin sahifasi uchun: kalit bo'lmasa yaratadi. */
async function getConfig(tenantId) {
  let row = await settingsRow(tenantId);
  if (!row) row = await prisma.companySettings.create({ data: { tenantId } });
  if (!row.siteFormKey) {
    // Poyga: ikki tab birdan ochilsa — faqat bittasi yozadi, ikkinchisi o'qiydi
    await prisma.companySettings.updateMany({ where: { id: row.id, siteFormKey: null }, data: { siteFormKey: newKey() } });
    row = await prisma.companySettings.findUnique({ where: { id: row.id } });
  }
  return { key: row.siteFormKey, domains: domainsOf(row) };
}

async function rotateKey(tenantId) {
  await getConfig(tenantId);
  const key = newKey();
  await prisma.companySettings.updateMany({ where: { tenantId }, data: { siteFormKey: key } });
  return getConfig(tenantId);
}

async function saveDomains(tenantId, input) {
  const domains = parseDomains(input);
  await getConfig(tenantId);
  await prisma.companySettings.updateMany({ where: { tenantId }, data: { siteFormDomains: domains.length ? domains.join(', ') : null } });
  return getConfig(tenantId);
}

/** Ochiq marshrut: kalit → { tenantId, domains } yoki null. */
async function resolveKey(key) {
  if (!key || !/^sf_[A-Za-z0-9_-]{16,64}$/.test(key)) return null;
  // Tenant qatori (plan, trialEndsAt, isDemo) — integratsiya shu KORXONA
  // tarifida bormi, chaqiruvchi hasIntegration('website', site.tenant) bilan
  // tekshiradi (ochiq manzilda sessiya yo'q, build tarifi SaaS'da noto'g'ri).
  const row = await prisma.companySettings.findUnique({
    where: { siteFormKey: key },
    include: { tenant: { select: { id: true, plan: true, trialEndsAt: true, isDemo: true } } }
  }).catch(() => null);
  return row ? { tenantId: row.tenantId, tenant: row.tenant, domains: domainsOf(row) } : null;
}

// ── Ma'lumot ────────────────────────────────────────────────────────
function oneLine(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(oneLine).filter(Boolean).join(', ');
  if (typeof v === 'object') return '';
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, MAX_VAL_LEN);
}

// Tilda ulanayotganda "test=test" yuboradi va 200 kutadi
function isProbe(body) {
  const keys = Object.keys(body || {});
  return keys.length === 1 && keys[0] === 'test';
}

// Yashirin maydon to'ldirilgan — bot
function isBot(body) {
  return !!oneLine(body && (body._gotcha || body._honeypot));
}

// ── Maydonlarni tanish ──────────────────────────────────────────────
// Saytlar maydonlarni har xil nomlaydi: "phone", "Телефон", "Номер телефона",
// "mobile", "your-phone", "fio", "Ваше имя"... leadService o'zbekcha/inglizcha
// nomlarni taniydi, lekin ruscha va konstruktor nomlarini emas — telefon
// topilmay ariza rad etilardi. Shuning uchun telefon va ism shu yerda
// aniqlanib, standart "phone"/"name" kalitiga qo'yiladi.
const PHONE_KEY_RE = /(phone|tel|mobil|nomer|raqam|number|whats|телефон|тел\b|номер|моб|aloqa|contact|связ)/i;
const NAME_KEY_RE = /(name|ism|fio|f\.i\.o|имя|фио|клиент|mijoz|customer|client)/i;
const NOT_NAME_RE = /(form|page|sahifa|company|kompan|firma|site|sayt|file|utm|campaign|user_?name|login|email|tranid|product|mahsulot|xizmat)/i;
const PHONE_VALUE_RE = /^[\s\d()+\-.]{7,25}$/;

// Haqiqiy telefon raqammi: 9 xonali mahalliy, 998 bilan 12 xonali yoki
// "+" bilan boshlangan xalqaro (10–15 xona)
function looksLikePhone(v) {
  const s = String(v || '').trim();
  if (!PHONE_VALUE_RE.test(s)) return false;
  const d = s.replace(/\D/g, '');
  return d.length === 9 || (d.length === 12 && d.startsWith('998')) || (s.startsWith('+') && d.length >= 10 && d.length <= 15);
}

/** { maydon: qiymat } dan telefon va ism kalitlarini topadi. */
function detectContact(fields) {
  const keys = Object.keys(fields);
  const phoneKey = keys.find(k => PHONE_KEY_RE.test(k) && looksLikePhone(fields[k]))
    || keys.find(k => looksLikePhone(fields[k]));
  const nameKey = keys.find(k => k !== phoneKey && NAME_KEY_RE.test(k) && !NOT_NAME_RE.test(k) && !looksLikePhone(fields[k]));
  return { phoneKey: phoneKey || null, nameKey: nameKey || null };
}

// Ichma-ich ma'lumotni tekis qiladi:
//  • WordPress/Elementor: fields[phone][value]=..., fields[phone][title]="Телефон"
//  • jQuery serializeArray: [{ name: 'phone', value: '...' }]
//  • oddiy obyekt: { contact: { phone: '...' } } → "contact phone"
function flatten(src, out, prefix, depth) {
  for (const [rawKey, v] of Object.entries(src || {})) {
    const key = String(rawKey).trim();
    if (!key) continue;
    const label = prefix ? `${prefix} ${key}` : key;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ('value' in v || 'raw_value' in v) {
        const t = oneLine(v.title || v.label) || key;
        out[out[t] === undefined ? t : label] = v.raw_value !== undefined && v.raw_value !== '' ? v.raw_value : v.value;
      } else if (depth < 3) {
        // "fields", "data", "form" kabi o'ram kalitlari nomga qo'shilmaydi
        flatten(v, out, /^(fields|data|form|payload|lead|entry|form_fields|values)$/i.test(key) ? prefix : label, depth + 1);
      }
    } else if (Array.isArray(v) && v.length && v.every(x => x && typeof x === 'object' && 'name' in x && 'value' in x)) {
      for (const x of v) out[String(x.name)] = x.value;
    } else {
      out[label] = v;
    }
  }
  return out;
}

/**
 * Forma maydonlarini lead uchun tozalaydi: texnik maydonlar tashlanadi,
 * uzunlik/son cheklanadi, telefon va ism standart kalitga qo'yiladi,
 * sahifa manzili va UTM teglari qo'shiladi.
 */
function cleanPayload(body, { referer } = {}) {
  const src = body && typeof body === 'object' ? body : {};
  const flat = flatten(src, {}, '', 0);
  const fields = {};
  let n = 0;
  for (const [rawKey, rawVal] of Object.entries(flat)) {
    const key = String(rawKey).trim().slice(0, MAX_KEY_LEN);
    if (!key || key.startsWith('_') || DROP_KEYS.has(key.toLowerCase())) continue;
    const val = oneLine(rawVal);
    if (!val) continue;
    if (++n > MAX_FIELDS) break;
    fields[UTM_LABELS[key.toLowerCase()] || key] = val;
  }

  // Telefon va ism — birinchi o'rinda, standart nom bilan
  const { phoneKey, nameKey } = detectContact(fields);
  const out = {};
  if (nameKey) out.name = fields[nameKey];
  if (phoneKey) out.phone = fields[phoneKey];
  for (const [k, v] of Object.entries(fields)) {
    if (k === nameKey || k === phoneKey) continue;
    if ((k === 'name' && out.name) || (k === 'phone' && out.phone)) continue;
    out[k] = v;
  }

  // Tilda: tranid — arizaning noyob raqami (qayta yuborilsa ikki marta tushmasin)
  if (out.tranid && !out.lead_id) out.lead_id = 'site-' + out.tranid;
  delete out.tranid;
  delete out.formid;

  // Sahifa: forma o'zi yuborgan _page yoki brauzer Referer'i
  const page = oneLine(src._page) || oneLine(referer);
  if (page && /^https?:\/\//i.test(page)) {
    out[PAGE_LABEL] = page.slice(0, 300);
    try {
      const u = new URL(page);
      for (const [k, label] of Object.entries(UTM_LABELS)) {
        const v = u.searchParams.get(k);
        if (v && !out[label]) out[label] = v.slice(0, 200);
      }
    } catch (_) { /* noto'g'ri URL — UTM'siz */ }
  }
  if (!out.form_name && src._form) out.form_name = oneLine(src._form).slice(0, 120);
  return out;
}

/**
 * Brauzer/konstruktor yuborgan xom tanani obyektga aylantiradi:
 * JSON yoki "a=1&b=2" ko'rinishidagi text/plain (sendBeacon, no-cors fetch).
 */
function parseTextBody(text) {
  const s = String(text || '').trim();
  if (!s) return {};
  if (s.startsWith('{') || s.startsWith('[')) {
    try { const j = JSON.parse(s); return Array.isArray(j) ? flatten({ x: j }, {}, '', 0) : (j && typeof j === 'object' ? j : {}); }
    catch (_) { return {}; }
  }
  if (s.includes('=')) return Object.fromEntries(new URLSearchParams(s));
  return {};
}

// ── Oxirgi rad etilgan ariza (diagnostika) ──────────────────────────
// Admin "lid kelmayapti" deganda sababini Integratsiyalar sahifasida
// ko'rsin. Faqat maydon NOMLARI saqlanadi (qiymatlar — shaxsiy ma'lumot).
async function recordReject(tenantId, { reason, fields, contentType, from }) {
  const info = {
    at: new Date().toISOString(),
    reason: String(reason || '').slice(0, 200),
    fields: (fields || []).filter(k => !String(k).startsWith('_')).slice(0, 30).map(k => String(k).slice(0, 60)),
    contentType: String(contentType || '').split(';')[0].slice(0, 80) || null,
    from: from || null
  };
  await prisma.companySettings.updateMany({ where: { tenantId }, data: { siteFormLastError: JSON.stringify(info) } }).catch(() => {});
}

async function lastReject(tenantId) {
  const row = await prisma.companySettings.findFirst({ where: { tenantId }, select: { siteFormLastError: true }, orderBy: { id: 'asc' } }).catch(() => null);
  if (!row || !row.siteFormLastError) return null;
  try { return JSON.parse(row.siteFormLastError); } catch (_) { return null; }
}

// Ariza yuborilgach qayerga qaytarish: faqat http(s) va faqat arizani
// yuborgan saytning o'ziga (yoki ruxsat etilgan domenga) — begona saytga
// yo'naltirish (open redirect) uchun ishlatib bo'lmasin.
function safeRedirect(raw, req, domains) {
  const s = oneLine(raw);
  if (!s || !/^https?:\/\//i.test(s)) return null;
  const host = normalizeHost(s);
  if (!host) return null;
  const from = requestHost(req);
  if ((from && host === from) || (domains.length && hostAllowed(host, domains))) return s;
  return null;
}

module.exports = {
  PAGE_LABEL, UTM_LABELS, SiteFormError, getConfig, rotateKey, saveDomains, resolveKey, parseDomains,
  normalizeHost, requestHost, hostAllowed, cleanPayload, isProbe, isBot, safeRedirect,
  looksLikePhone, detectContact, parseTextBody, recordReject, lastReject
};
