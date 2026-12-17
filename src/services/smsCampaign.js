/**
 * SMS RASSILKA — matn, qabul qiluvchilar va yuborish mexanizmi
 * ═══════════════════════════════════════════════════════════════
 * Marshrutlar (src/routes/sms.js) faqat so'rovni tekshiradi; bu yerda:
 *   • matn shablonini ({ism} {shahar} {telefon}) har bir mijozga moslash
 *     va SMS bo'laklari (segment) sonini hisoblash;
 *   • filtr bo'yicha qabul qiluvchilarni yig'ish (tenant + egalik +
 *     voz kechganlar + takroriy raqamlar);
 *   • fon rejimida (shu jarayon ichida) partiyalab yuborish, server qayta
 *     ishga tushsa — "sending" holatida qolgan rassilkani davom ettirish;
 *   • Eskiz yetkazilganlik callback'ini qayta ishlash.
 *
 * ASOSIY QOIDA: bitta rassilkada bitta raqamga SMS IKKI MARTA ketmasligi
 * kerak. Shuning uchun:
 *   – raqamlar yig'ishda takrorlanmaydi (dedupe);
 *   – xabar yuborishdan OLDIN atomik tarzda "band qilinadi" (providerId
 *     yoziladi, FOR UPDATE SKIP LOCKED) — ikki jarayon bir xabarni ololmaydi;
 *   – Eskiz javobi noma'lum bo'lsa (timeout, 5xx) xabar QAYTA YUBORILMAYDI,
 *     "failed" deb belgilanadi; agar u aslida yetib borgan bo'lsa, Eskiz
 *     callback'i uni baribir "delivered" ga o'tkazadi.
 */
const prisma = require('../config/database');
const eskiz = require('./eskiz');
const { dealOwnershipWhere } = require('../utils/dealAccess');
const { maskPhone } = require('../utils/logSafe');

const MAX_TEXT_LENGTH = 1000;
const MAX_RECIPIENTS = 10000;
// Takroriy/yaroqsiz raqamlar chiqib ketgandan keyin ham 10 000 ga yetish
// uchun bazadan biroz ko'proq o'qiymiz, lekin cheksiz emas (xotira).
const MAX_SCAN = 50000;
const BATCH_SIZE = 100;
const BATCH_DELAY_MS = () => {
  const v = Number(process.env.SMS_BATCH_DELAY_MS);
  return Number.isFinite(v) && v >= 0 ? v : 1000;
};
// Band qilingan, lekin shuncha vaqtdan beri o'zgarmagan xabar — uni olgan
// jarayon o'lgan deb hisoblanadi.
const STALE_CLAIM_MS = 2 * 60 * 1000;

// Rassilkani to'xtatadigan xatolar: keyingi xabarlarda ham aynan shu xato
// takrorlanadi (login noto'g'ri, balans yo'q, matn tasdiqlanmagan...),
// shuning uchun 10 000 ta behuda so'rov yuborilmaydi.
const FATAL_CODES = new Set(['not_configured', 'auth', 'unauthorized', 'balance', 'sender', 'moderation']);

// ═══════════════════════════ MATN ═══════════════════════════════

// GSM 03.38 asosiy jadvali va kengaytmasi (kengaytma belgisi 2 o'rin oladi)
const GSM7_BASIC = new Set(Array.from(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
));
const GSM7_EXT = new Set(Array.from('^{}\\[~]|€\f'));

/**
 * SMS bo'laklari soni. Lotin (GSM-7): 160 belgi, ko'p qismli bo'lsa har
 * qism 153. Bitta bo'lsa ham GSM'da yo'q belgi (kirill, ʻ, emoji) bo'lsa —
 * butun xabar UCS-2: 70, ko'p qismlida 67. Narx bo'lak soniga qarab olinadi,
 * shuning uchun foydalanuvchi buni yuborishdan OLDIN ko'rishi kerak.
 */
function smsSegments(text) {
  const s = String(text || '');
  if (!s) return { encoding: 'gsm7', length: 0, segments: 0 };
  let gsm = true, units = 0;
  for (const ch of s) {
    if (GSM7_BASIC.has(ch)) units += 1;
    else if (GSM7_EXT.has(ch)) units += 2;
    else { gsm = false; break; }
  }
  if (gsm) return { encoding: 'gsm7', length: units, segments: units <= 160 ? 1 : Math.ceil(units / 153) };
  const len = s.length; // UTF-16 kod birliklari — UCS-2 aynan shunday sanaydi
  return { encoding: 'ucs2', length: len, segments: len <= 70 ? 1 : Math.ceil(len / 67) };
}

/** {ism} {shahar} {telefon} o'zgaruvchilarini mijoz ma'lumoti bilan almashtirish. */
function renderText(template, r) {
  return String(template || '').replace(/\{\s*(ism|shahar|telefon)\s*\}/gi, (_, key) => {
    const k = key.toLowerCase();
    if (k === 'ism') return String((r && r.name) || '').trim();
    if (k === 'shahar') return String((r && r.city) || '').trim();
    return r && r.phone ? '+' + r.phone : '';
  }).replace(/[ \t]{2,}/g, ' ').trim();
}

/** Matnni tekshirish. @returns {string|null} xato matni */
function validateText(text) {
  if (typeof text !== 'string') return "Matn satr ko'rinishida bo'lishi kerak";
  if (!text.trim()) return "SMS matni bo'sh";
  if (text.length > MAX_TEXT_LENGTH) return `SMS matni ${MAX_TEXT_LENGTH} belgidan oshmasligi kerak`;
  return null;
}

// ═══════════════════════════ FILTR ══════════════════════════════

/**
 * Filtrni tekshirib, toza ko'rinishga keltiradi.
 * @returns {{filter?: object, error?: string}}
 */
function parseFilter(raw) {
  if (raw === undefined || raw === null || raw === '') return { filter: {} };
  let f = raw;
  if (typeof f === 'string') {
    try { f = JSON.parse(f); } catch (_) { return { error: "Filtr noto'g'ri formatda" }; }
  }
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { error: "Filtr obyekt bo'lishi kerak" };

  const out = {};
  const intList = (key, max) => {
    if (f[key] === undefined || f[key] === null) return null;
    if (!Array.isArray(f[key])) return `${key} ro'yxat bo'lishi kerak`;
    if (f[key].length > max) return `${key}: ko'pi bilan ${max} ta`;
    const ids = [];
    for (const v of f[key]) {
      const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
      if (!Number.isInteger(n) || n <= 0) return `${key}: noto'g'ri ID`;
      ids.push(n);
    }
    if (ids.length) out[key] = [...new Set(ids)];
    return null;
  };
  const strList = (key, max) => {
    if (f[key] === undefined || f[key] === null) return null;
    if (!Array.isArray(f[key])) return `${key} ro'yxat bo'lishi kerak`;
    if (f[key].length > max) return `${key}: ko'pi bilan ${max} ta`;
    const vals = [];
    for (const v of f[key]) {
      if (typeof v !== 'string' || !v.trim() || v.length > 100) return `${key}: noto'g'ri qiymat`;
      vals.push(v.trim());
    }
    if (vals.length) out[key] = [...new Set(vals)];
    return null;
  };
  const err = intList('stageIds', 200) || strList('sources', 50) || strList('cities', 200) || intList('clientIds', MAX_RECIPIENTS);
  if (err) return { error: err };
  return { filter: out };
}

/**
 * Qabul qiluvchilar ro'yxati.
 * Har doim: shu tenant, telefoni bor, SMS'dan voz kechmagan, raqami yaroqli,
 * takrorlanmagan, 10 000 tadan oshmagan.
 * Sdelka bo'yicha filtr (bosqich/manba) admin bo'lmagan foydalanuvchida
 * faqat O'ZI ko'ra oladigan sdelkalar bo'yicha ishlaydi (dealOwnershipWhere) —
 * aks holda begona sdelkalar mijozlariga rassilka qilib, ularning ro'yxatini
 * bilib olish mumkin bo'lardi. Mijozning o'zi — kompaniya darajasidagi yozuv.
 *
 * @returns {Promise<{recipients: Array<{clientId:number,name:string,city:string|null,phone:string}>, capped: boolean}>}
 */
async function resolveRecipients(user, filter) {
  const tenantId = user.tenantId;
  const and = [
    { tenantId },
    { smsOptOut: false },
    { OR: [{ phone: { not: null } }, { phone2: { not: null } }] }
  ];
  if (filter.cities && filter.cities.length) {
    and.push({ OR: filter.cities.map(c => ({ city: { equals: c, mode: 'insensitive' } })) });
  }
  if (filter.clientIds && filter.clientIds.length) {
    and.push({ id: { in: filter.clientIds } });
  }
  if ((filter.stageIds && filter.stageIds.length) || (filter.sources && filter.sources.length)) {
    const dealAnd = [{ tenantId }];
    if (filter.stageIds && filter.stageIds.length) dealAnd.push({ stageId: { in: filter.stageIds } });
    if (filter.sources && filter.sources.length) dealAnd.push({ source: { in: filter.sources } });
    const own = dealOwnershipWhere(user);
    if (own) dealAnd.push(own);
    and.push({ deals: { some: { AND: dealAnd } } });
  }

  const rows = await prisma.client.findMany({
    where: { AND: and },
    select: { id: true, name: true, city: true, phone: true, phone2: true },
    orderBy: { id: 'asc' },
    take: MAX_SCAN
  });

  const seen = new Set();
  const recipients = [];
  let capped = false;
  for (const c of rows) {
    const phone = eskiz.toSmsPhone(c.phone) || eskiz.toSmsPhone(c.phone2);
    if (!phone || seen.has(phone)) continue;
    if (recipients.length >= MAX_RECIPIENTS) { capped = true; break; }
    seen.add(phone);
    recipients.push({ clientId: c.id, name: c.name || '', city: c.city || null, phone });
  }
  return { recipients, capped };
}

// ═══════════════════════ JONLI YANGILANISH ═══════════════════════

// server.js dagi broadcast() — marshrut moduli birinchi so'rovda beradi
// (fon jarayonida req yo'q). Bo'lmasa sahifa o'zi davriy so'rab turadi.
let broadcastFn = null;
function setBroadcaster(fn) { if (typeof fn === 'function') broadcastFn = fn; }

function emitProgress(c) {
  if (!broadcastFn || !c || !c.tenantId) return;
  try {
    broadcastFn({
      type: 'sms_campaign_progress',
      tenantId: c.tenantId,
      campaignId: c.id,
      total: c.total,
      sent: c.sent,
      failed: c.failed,
      delivered: c.delivered,
      status: c.status
    });
  } catch (_) { /* jonli yangilanish — qo'shimcha qulaylik */ }
}

/** Hisoblagichlarni xabarlar holatidan qayta hisoblash (yagona haqiqat manbai). */
async function recount(campaignId) {
  const groups = await prisma.smsMessage.groupBy({
    by: ['status'], where: { campaignId }, _count: { _all: true }
  });
  const n = (s) => (groups.find(g => g.status === s) || { _count: { _all: 0 } })._count._all;
  const delivered = n('delivered');
  const sent = n('sent') + delivered; // "yuborildi" = Eskiz qabul qildi (yetkazilganlari ham)
  const failed = n('failed');
  const total = groups.reduce((a, g) => a + g._count._all, 0);
  return prisma.smsCampaign.update({
    where: { id: campaignId },
    data: { sent, delivered, failed, total },
    select: { id: true, tenantId: true, status: true, total: true, sent: true, delivered: true, failed: true }
  });
}

// Callback'lar minglab keladi — har biri uchun qayta hisoblamasdan,
// rassilka bo'yicha 1.5 soniyada bir marta.
const recountTimers = new Map();
function scheduleRecount(campaignId) {
  if (recountTimers.has(campaignId)) return;
  const t = setTimeout(async () => {
    recountTimers.delete(campaignId);
    try { emitProgress(await recount(campaignId)); } catch (_) { /* keyingi callback qayta urinadi */ }
  }, 1500);
  if (t.unref) t.unref();
  recountTimers.set(campaignId, t);
}

// ═══════════════════════════ YUBORISH ═══════════════════════════

/** Callback manzili; ommaviy manzil sozlanmagan bo'lsa null (Eskiz'ga berilmaydi). */
async function callbackUrlFor(tenantId) {
  const base = String(process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { webhookToken: true } });
  return t && t.webhookToken ? `${base}/api/sms/callback/${encodeURIComponent(t.webhookToken)}` : null;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Navbatdagi partiyani atomik band qilish: providerId = 'sel<id>' (bu
 * Eskiz'ga user_sms_id sifatida ketadi va callback shu bilan qaytadi).
 * SKIP LOCKED — ikkinchi server nusxasi xuddi shu xabarlarni ololmaydi.
 */
async function claimBatch(campaignId) {
  return prisma.$queryRaw`
    UPDATE sms_messages SET "providerId" = 'sel' || id::text, "updatedAt" = NOW()
    WHERE id IN (
      SELECT id FROM sms_messages
      WHERE "campaignId" = ${campaignId} AND status = 'queued' AND "providerId" IS NULL
      ORDER BY id LIMIT ${BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, phone, text`;
}

async function markFailed(ids, error) {
  if (!ids.length) return;
  await prisma.smsMessage.updateMany({
    where: { id: { in: ids }, status: 'queued' },
    data: { status: 'failed', error: String(error).slice(0, 300) }
  });
}

class FatalSendError extends Error {}

/** Band qilingan partiyani yuborish. Fatal xatoda FatalSendError otadi. */
async function sendClaimed(c, rows, callbackUrl) {
  const ids = rows.map(r => r.id);
  try {
    await eskiz.sendBatch(c.tenantId, {
      messages: rows.map(r => ({ user_sms_id: 'sel' + r.id, to: r.phone, text: r.text })),
      dispatchId: c.id,
      callbackUrl
    });
    await prisma.smsMessage.updateMany({ where: { id: { in: ids }, status: 'queued' }, data: { status: 'sent', error: null } });
    return;
  } catch (e) {
    if (FATAL_CODES.has(e.code)) {
      await markFailed(ids, e.message);
      throw new FatalSendError(e.message);
    }
    if (e.definitive === false) {
      // Eskiz so'rovni olgan-olmagani noma'lum — qayta yuborish = mijozga
      // ikki marta SMS. Yetib borgan bo'lsa callback baribir tuzatadi.
      await markFailed(ids, `${e.message} Holat noma'lum — takroriy SMS bo'lmasligi uchun qayta yuborilmadi.`);
      return;
    }
    // So'rov aniq rad etildi (hech narsa yuborilmadi) — har birini alohida
    // yuborib ko'ramiz: bitta yomon raqam butun partiyani yiqitmasin.
  }

  for (const r of rows) {
    try {
      const res = await eskiz.sendSms(c.tenantId, { phone: r.phone, text: r.text, callbackUrl });
      await prisma.smsMessage.updateMany({
        where: { id: r.id, status: 'queued' },
        data: { status: 'sent', error: null, ...(res.id ? { providerId: res.id } : {}) }
      });
    } catch (e) {
      if (FATAL_CODES.has(e.code)) {
        await markFailed([r.id], e.message);
        throw new FatalSendError(e.message);
      }
      await markFailed([r.id], e.definitive === false
        ? `${e.message} Holat noma'lum — qayta yuborilmadi.`
        : e.message);
    }
    await sleep(Math.min(BATCH_DELAY_MS(), 100));
  }
}

/** Navbat bo'shagach rassilkani yakunlash. */
async function finish(campaignId, forceStatus) {
  const stuck = await prisma.smsMessage.findMany({
    where: { campaignId, status: 'queued' }, select: { id: true, providerId: true, updatedAt: true }
  });
  if (stuck.length && !forceStatus) {
    // Band qilingan, lekin natijasi yozilmagan xabarlar: yangi bo'lsa —
    // boshqa jarayon hozir yuboryapti, u o'zi yakunlaydi.
    const fresh = stuck.some(m => !m.providerId || Date.now() - new Date(m.updatedAt).getTime() < STALE_CLAIM_MS);
    if (fresh) return null;
    await markFailed(stuck.map(m => m.id), "Server yuborish paytida qayta ishga tushdi — holat noma'lum, qayta yuborilmadi.");
  }
  const c = await recount(campaignId);
  const status = forceStatus || ((c.sent > 0 || c.total === 0) ? 'done' : 'failed');
  await prisma.smsCampaign.updateMany({
    where: { id: campaignId, status: 'sending' },
    data: { status, finishedAt: new Date() }
  });
  const fin = await prisma.smsCampaign.findUnique({
    where: { id: campaignId },
    select: { id: true, tenantId: true, status: true, total: true, sent: true, delivered: true, failed: true }
  });
  emitProgress(fin);
  return fin;
}

const running = new Set();

/**
 * Rassilkani fon rejimida yuborish (shu jarayon ichida). Bir rassilka
 * bir jarayonda bir marta ishlaydi; holat "sending" dan boshqa bo'lsa
 * (bekor qilindi) — keyingi partiyadan oldin to'xtaydi.
 */
async function runCampaign(campaignId) {
  if (running.has(campaignId)) return;
  running.add(campaignId);
  try {
    const head = await prisma.smsCampaign.findUnique({ where: { id: campaignId }, select: { id: true, tenantId: true, status: true } });
    if (!head || head.status !== 'sending') return;
    const callbackUrl = await callbackUrlFor(head.tenantId);

    for (;;) {
      const c = await prisma.smsCampaign.findUnique({ where: { id: campaignId }, select: { id: true, tenantId: true, status: true } });
      if (!c || c.status !== 'sending') break;
      const rows = await claimBatch(campaignId);
      if (!rows.length) { await finish(campaignId); break; }
      try {
        await sendClaimed(c, rows, callbackUrl);
      } catch (e) {
        if (!(e instanceof FatalSendError)) throw e;
        // Qolgan navbatni ham shu sabab bilan yopamiz — ular ham yiqiladi
        await prisma.smsMessage.updateMany({
          where: { campaignId, status: 'queued', providerId: null },
          data: { status: 'failed', error: e.message.slice(0, 300) }
        });
        console.warn(`[SMS] rassilka #${campaignId} to'xtatildi: ${e.message}`);
        await finish(campaignId, 'failed');
        break;
      }
      emitProgress(await recount(campaignId));
      await sleep(BATCH_DELAY_MS());
    }
  } catch (e) {
    console.error(`[SMS] rassilka #${campaignId} xatosi:`, e.message);
  } finally {
    running.delete(campaignId);
  }
}

/** Fon jarayonini ishga tushirish (so'rovni kutdirmaydi). */
function startCampaign(campaignId) {
  setImmediate(() => { runCampaign(campaignId).catch(() => {}); });
}

/**
 * Server qayta ishga tushganda "sending" holatida qolgan rassilkalarni
 * davom ettirish. Baza hali tayyor bo'lmasa — keyinroq yana urinadi.
 */
function scheduleResume(attempt = 0) {
  if (String(process.env.SMS_RESUME_ON_START || 'true').toLowerCase() === 'false') return;
  const delay = attempt === 0 ? 5000 : 30000;
  const t = setTimeout(async () => {
    try {
      const list = await prisma.smsCampaign.findMany({ where: { status: 'sending' }, select: { id: true } });
      if (list.length) console.log(`[SMS] ${list.length} ta tugallanmagan rassilka davom ettirilmoqda`);
      for (const c of list) startCampaign(c.id);
    } catch (e) {
      if (attempt < 5) scheduleResume(attempt + 1);
      else console.warn('[SMS] tugallanmagan rassilkalarni tiklab bo\'lmadi:', e.message);
    }
  }, delay);
  if (t.unref) t.unref();
}

// ═══════════════════════════ CALLBACK ═══════════════════════════

/**
 * Eskiz yetkazilganlik hisobotini qo'llash. Tenant URL tokenidan
 * aniqlanadi (chaqiruvchi beradi) — body'dagi hech narsaga ishonilmaydi,
 * xabar faqat SHU tenant ichida providerId bo'yicha qidiriladi.
 */
async function applyDeliveryReport(tenantId, body) {
  if (!body || typeof body !== 'object') return false;
  const mapped = eskiz.mapDeliveryStatus(body.status);
  if (!mapped) return false;
  const ids = [body.message_id, body.user_sms_id, body.id, body.request_id]
    .filter(v => (typeof v === 'string' || typeof v === 'number') && String(v).length > 0 && String(v).length <= 100)
    .map(String);
  if (!ids.length) return false;

  const msg = await prisma.smsMessage.findFirst({
    where: { tenantId, providerId: { in: ids } },
    select: { id: true, status: true, campaignId: true }
  });
  if (!msg) return false;
  // "delivered" — yakuniy holat; kechikkan "failed" hisobot uni buzmasin
  if (msg.status === 'delivered' || msg.status === mapped) return false;

  const code = String(body.status).toUpperCase().replace(/[^A-Z_]/g, '').slice(0, 20);
  await prisma.smsMessage.update({
    where: { id: msg.id },
    data: { status: mapped, error: mapped === 'failed' ? `Yetkazilmadi (${code})` : null }
  });
  if (msg.campaignId) scheduleRecount(msg.campaignId);
  return true;
}

module.exports = {
  MAX_TEXT_LENGTH,
  MAX_RECIPIENTS,
  smsSegments,
  renderText,
  validateText,
  parseFilter,
  resolveRecipients,
  setBroadcaster,
  emitProgress,
  recount,
  callbackUrlFor,
  startCampaign,
  runCampaign,
  scheduleResume,
  applyDeliveryReport,
  maskPhone
};
