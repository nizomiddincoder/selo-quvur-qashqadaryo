/**
 * TELEGRAM SHAXSIY PROFIL (MTProto) — CRM CHATI
 * ═══════════════════════════════════════════════════════════════
 * Kompaniya admini Integratsiyalar sahifasida o'z Telegram profilini
 * (telefon + kod [+ 2FA parol]) ulaydi. Shundan keyin:
 *   • profilga kelgan SHAXSIY (private) xabarlar CRM Telegram chatiga
 *     tushadi, yozgan odam mijoz sifatida avtomatik yaratiladi;
 *   • operator CRM'dan yozgan javob shu profil nomidan yuboriladi;
 *   • telefondan yozilgan javoblar ham CRM tarixida ko'rinadi.
 *
 * Har bir kompaniya (tenant) uchun bitta doimiy ulanish — Map'da.
 *
 * XAVFSIZLIK:
 *   • sessiya satri va API Hash bazada shifrlangan (utils/secretBox);
 *   • Telegram'ning xizmat xabarlari (777000 — LOGIN KODLARI!) va botlar
 *     CRM'ga HECH QACHON yozilmaydi: aks holda har bir operator chatda
 *     kirish kodini ko'rib, profilni egallab olishi mumkin edi;
 *   • guruh/kanal xabarlari olinmaydi — faqat shaxsiy suhbatlar;
 *   • sessiya Telegram tomonida bekor qilinsa (AUTH_KEY_UNREGISTERED,
 *     SESSION_REVOKED ...) bazadagi sessiya o'chiriladi;
 *   • fayl yuborishda faqat O'Z /uploads papkamizdagi fayl olinadi —
 *     tashqi URL'ni server yuklab olmaydi (SSRF yo'q).
 */
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const { seal, open, isSealed } = require('../utils/secretBox');

// Telegram xizmat akkauntlari: 777000 — "Telegram" (login kodlari),
// 42777 — eski xizmat akkaunti. Bu xabarlar hech qachon CRM'ga tushmaydi.
const SERVICE_USER_IDS = new Set(['777000', '42777']);
const REVOKED_ERRORS = ['AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN', 'AUTH_KEY_DUPLICATED'];

const live = new Map(); // tenantId -> { client, ready: Promise, meId }
let broadcastFn = null;

function lib() {
  // Kutubxona faqat kerak bo'lganda yuklanadi (Telegram yo'q tarifda xotira olmaydi)
  const { TelegramClient, Api } = require('telegram');
  const { StringSession } = require('telegram/sessions');
  const { NewMessage } = require('telegram/events');
  const { LogLevel } = require('telegram/extensions/Logger');
  return { TelegramClient, Api, StringSession, NewMessage, LogLevel };
}

// Tarmoq osilib qolsa HTTP so'rov ham cheksiz kutmasin
function withTimeout(promise, ms, fallback) {
  let t;
  return Promise.race([
    promise,
    new Promise(resolve => { t = setTimeout(() => resolve(fallback), ms); if (t.unref) t.unref(); })
  ]).finally(() => clearTimeout(t));
}

function errCode(e) {
  return String((e && (e.errorMessage || e.message)) || '');
}
function isRevokedError(e) {
  const c = errCode(e);
  return REVOKED_ERRORS.some(x => c.includes(x));
}

/**
 * Klientni TO'LIQ to'xtatadi. disconnect() gramJS'ning yangilanish siklini
 * (_updateLoop) to'xtatmaydi: yopilgan klient har ~40 soniyada
 * "Error: TIMEOUT" yozib, xotirada qolib ketadi. destroy() siklni ham
 * to'xtatadi. Hech qachon xato tashlamaydi va osilib qolmaydi.
 */
async function destroyClient(client) {
  if (!client) return;
  await withTimeout((async () => {
    try { await client.disconnect(); } catch (_) {}
    try { await client.destroy(); } catch (_) {}
  })(), 5000);
}

/**
 * Shifrlash konteksti (AES-GCM AAD): shifrlangan qiymat faqat O'Z kompaniyasi
 * va O'Z maydoni uchun ochiladi. Baza ustidan yozish huquqi bo'lgan kishi
 * A kompaniyaning sessiyasini B kompaniya qatoriga ko'chirib qo'ysa yoki
 * apiHash bilan sessiyani almashtirsa — open() null qaytaradi.
 */
function sealContext(tenantId, field) {
  return `telegram:${field}:tenant:${tenantId}`;
}

function newClient(sessionString, apiId, apiHash) {
  const { TelegramClient, StringSession, LogLevel } = lib();
  const client = new TelegramClient(new StringSession(sessionString || ''), Number(apiId), apiHash, {
    connectionRetries: 5,
    autoReconnect: true
  });
  // Kutubxonaning o'z loglari (har bir ulanish/so'rov) Railway logini to'ldirmasin
  try { client.setLogLevel(LogLevel.ERROR); } catch (_) {}
  return client;
}

async function loadCredentials(tenantId) {
  const s = await prisma.companySettings.findFirst({
    where: { tenantId },
    select: { id: true, telegramSessionString: true, telegramApiId: true, telegramApiHash: true }
  });
  if (!s || !s.telegramSessionString || !s.telegramApiId || !s.telegramApiHash) return null;
  const sessionCtx = sealContext(tenantId, 'session');
  const hashCtx = sealContext(tenantId, 'apiHash');
  const session = open(s.telegramSessionString, sessionCtx);
  const apiHash = open(s.telegramApiHash, hashCtx);
  if (!session || !apiHash) {
    console.warn(`[Telegram MTProto] Tenant ${tenantId}: sessiyani ochib bo'lmadi (shifrlash kaliti o'zgarganmi?) — qayta ulash kerak`);
    return null;
  }
  // Eski yozuvlar (ochiq yoki kontekstsiz v1 shifr) shu yerda joriy
  // formatga (v2 + kompaniya/maydon konteksti) o'tkaziladi
  if (!isSealed(s.telegramSessionString, sessionCtx) || !isSealed(s.telegramApiHash, hashCtx)) {
    await prisma.companySettings.update({
      where: { id: s.id },
      data: { telegramSessionString: seal(session, sessionCtx), telegramApiHash: seal(apiHash, hashCtx) }
    }).catch(e => console.error('[Telegram MTProto] Sessiyani shifrlashda xato:', e.message));
  }
  return { session, apiId: Number(s.telegramApiId), apiHash };
}

/** Sessiya Telegram tomonida bekor qilingan — bazadan o'chiramiz. */
async function forgetSession(tenantId, reason) {
  console.warn(`[Telegram MTProto] Tenant ${tenantId}: sessiya bekor qilingan (${reason}) — o'chirildi, qayta ulash kerak`);
  await prisma.companySettings.updateMany({
    where: { tenantId },
    data: { telegramSessionString: null }
  }).catch(() => {});
}

function describeMedia(msg) {
  if (msg.photo) return { type: 'image', label: '[Rasm]' };
  if (msg.voice) return { type: 'audio', label: '[Ovozli xabar]' };
  if (msg.videoNote || msg.video) return { type: 'video', label: '[Video]' };
  if (msg.sticker) return { type: 'sticker', label: '[Stiker]' };
  if (msg.document) return { type: 'document', label: '[Fayl]' };
  return null;
}

async function handleNewMessage(tenantId, event) {
  const msg = event.message;
  if (!msg || !event.isPrivate) return; // faqat shaxsiy suhbatlar

  const peerUserId = msg.peerId && msg.peerId.userId != null ? String(msg.peerId.userId) : null;
  if (!peerUserId || SERVICE_USER_IDS.has(peerUserId)) return;

  const entry = live.get(tenantId);
  if (entry && entry.meId === peerUserId) return; // "Saqlangan xabarlar"

  const chat = await msg.getChat().catch(() => null);
  if (!chat || chat.bot || chat.self) return;

  const media = describeMedia(msg);
  const text = (msg.message || '').slice(0, 4096) || (media ? media.label : '');
  if (!text && !media) return; // xizmat hodisasi (masalan, qo'ng'iroq)

  const isOutgoing = !!msg.out;
  const messageId = `mtp_${peerUserId}_${msg.id}`;
  const timestamp = msg.date ? new Date(msg.date * 1000) : new Date();
  const fullName = [chat.firstName, chat.lastName].filter(Boolean).join(' ').trim();
  const username = chat.username || null;
  const accessHash = chat.accessHash != null ? String(chat.accessHash) : null;

  let client = await prisma.client.findFirst({ where: { tenantId, telegramId: peerUserId } });
  if (!client) {
    // Telefondan begona odamga yozilgan xabar uchun mijoz yaratilmaydi —
    // CRM'ga faqat sizga YOZGAN odamlar tushadi.
    if (isOutgoing) return;
    try {
      client = await prisma.client.create({
        data: {
          tenantId,
          name: (fullName || (username ? '@' + username : `Telegram ${peerUserId}`)).replace(/[<>]/g, '').slice(0, 200),
          telegramId: peerUserId,
          telegramUsername: username,
          telegramAccessHash: accessHash,
          phone: chat.phone ? ('+' + String(chat.phone).replace(/\D/g, '')) : null,
          notes: 'Telegram (shaxsiy profil) orqali yangi murojaat.'
        }
      });
    } catch (e) {
      if (e.code !== 'P2002') throw e;
      client = await prisma.client.findFirst({ where: { tenantId, telegramId: peerUserId } });
    }
    if (!client) return;
  } else if ((accessHash && client.telegramAccessHash !== accessHash) || (username && client.telegramUsername !== username)) {
    await prisma.client.update({
      where: { id: client.id },
      data: { telegramAccessHash: accessHash || client.telegramAccessHash, telegramUsername: username || client.telegramUsername }
    }).catch(() => {});
  }

  // Takroriy hodisa yoki CRM'dan yuborilib allaqachon saqlangan xabar
  const dup = await prisma.telegramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } }, select: { id: true } });
  if (dup) return;

  let saved;
  try {
    saved = await prisma.telegramMessage.create({
      data: {
        tenantId,
        messageId,
        text,
        senderId: isOutgoing ? 'CRM' : peerUserId,
        recipientId: isOutgoing ? peerUserId : 'CRM',
        timestamp,
        isOutgoing,
        clientId: client.id,
        attachmentType: media ? media.type : null
      }
    });
  } catch (e) {
    if (e.code === 'P2002') return; // CRM'dan yuborilgan xabar — allaqachon saqlangan
    throw e;
  }

  if (!isOutgoing) {
    await prisma.client.update({ where: { id: client.id }, data: { telegramUnreadCount: { increment: 1 } } }).catch(() => {});
  }
  if (broadcastFn) {
    broadcastFn({
      type: 'telegram_message',
      tenantId,
      clientId: client.id,
      message: { ...saved, timestamp: saved.timestamp.toISOString() }
    });
  }
}

/**
 * Kompaniya profilini ulaydi (agar sessiya bo'lsa). Bir vaqtda ikki marta
 * chaqirilsa ham bitta ulanish ochiladi. Ulanmasa null.
 */
async function start(tenantId) {
  const existing = live.get(tenantId);
  if (existing) {
    try { await existing.ready; return existing.client; } catch (_) { return null; }
  }
  const creds = await loadCredentials(tenantId);
  if (!creds) return null;

  const { NewMessage } = lib();
  const client = newClient(creds.session, creds.apiId, creds.apiHash);
  const entry = { client, meId: null, ready: null };
  live.set(tenantId, entry);
  entry.ready = (async () => {
    await client.connect();
    if (!(await client.checkAuthorization())) {
      const e = new Error('AUTH_KEY_UNREGISTERED'); e.errorMessage = 'AUTH_KEY_UNREGISTERED'; throw e;
    }
    const me = await client.getMe();
    entry.meId = me && me.id != null ? String(me.id) : null;
    // Server qayta ishga tushgach javob yozish uchun kontaktlar keshini to'ldiramiz
    await client.getDialogs({ limit: 100 }).catch(() => {});
    client.addEventHandler((event) => {
      handleNewMessage(tenantId, event).catch(err => console.error(`[Telegram MTProto] Tenant ${tenantId} xabarni saqlashda xato:`, err.message));
    }, new NewMessage({}));
  })();

  try {
    await entry.ready;
    console.log(`[Telegram MTProto] Tenant ${tenantId}: profil ulandi, xabarlar qabul qilinmoqda`);
    return client;
  } catch (e) {
    live.delete(tenantId);
    await destroyClient(client);
    if (isRevokedError(e)) await forgetSession(tenantId, errCode(e));
    else console.warn(`[Telegram MTProto] Tenant ${tenantId}: ulanib bo'lmadi:`, errCode(e));
    return null;
  }
}

/** Ulanishni yopadi. logout=true bo'lsa sessiya Telegram tomonida ham bekor qilinadi. */
async function stop(tenantId, { logout = false } = {}) {
  let entry = live.get(tenantId);
  live.delete(tenantId);
  let client = entry && entry.client;
  if (!client && logout) {
    // Jonli ulanish yo'q bo'lsa ham sessiyani Telegram'da o'chirishga harakat qilamiz
    const creds = await loadCredentials(tenantId).catch(() => null);
    if (creds) {
      client = newClient(creds.session, creds.apiId, creds.apiHash);
      await withTimeout(client.connect().catch(() => {}), 8000);
    }
  }
  if (!client) return;
  if (logout) {
    const { Api } = lib();
    await withTimeout(client.invoke(new Api.auth.LogOut()).catch(() => { /* allaqachon bekor qilingan */ }), 8000);
  }
  await destroyClient(client);
}

function isLive(tenantId) {
  const e = live.get(tenantId);
  return !!(e && e.meId);
}

/** Jonli ulanishni qaytaradi (kerak bo'lsa ulaydi). */
async function getClient(tenantId) {
  return start(tenantId);
}

function resolveLocalUpload(attachmentUrl) {
  if (!attachmentUrl) return null;
  const m = String(attachmentUrl).match(/\/uploads\/([A-Za-z0-9._-]+)$/);
  if (!m) return null;
  const { UPLOADS_DIR } = require('../config/persistentDir');
  const p = path.join(UPLOADS_DIR, path.basename(m[1]));
  return fs.existsSync(p) ? p : null;
}

/**
 * CRM'dan mijozga xabar yuborish. Xato bo'lsa tushunarli matnli Error.
 * Qaytaradi: { messageId } — bazaga shu ID bilan yoziladi, shunda
 * Telegram'dan qaytib keladigan "out" hodisasi dublikat yaratmaydi.
 */
async function sendMessage({ tenantId, client: crmClient, text, attachmentUrl }) {
  const tg = await withTimeout(getClient(tenantId), 20000, null);
  if (!tg) throw new Error("Telegram profil ulanmagan yoki sessiya tugagan — Integratsiyalar sahifasida qayta ulang");
  const { Api } = lib();
  const bigInt = require('big-integer');

  let peer;
  if (crmClient.telegramAccessHash && /^\d+$/.test(String(crmClient.telegramId))) {
    peer = new Api.InputPeerUser({ userId: bigInt(String(crmClient.telegramId)), accessHash: bigInt(String(crmClient.telegramAccessHash)) });
  } else if (crmClient.telegramUsername) {
    peer = String(crmClient.telegramUsername).replace(/^@/, '');
  } else {
    peer = String(crmClient.telegramId);
  }

  const filePath = resolveLocalUpload(attachmentUrl);
  if (attachmentUrl && !filePath) throw new Error("Fayl topilmadi (faqat CRM'ga yuklangan fayl yuboriladi)");

  try {
    const sent = filePath
      ? await tg.sendFile(peer, { file: filePath, caption: text || '' })
      : await tg.sendMessage(peer, { message: text });
    const peerId = sent && sent.peerId && sent.peerId.userId != null ? String(sent.peerId.userId) : String(crmClient.telegramId);
    return { messageId: `mtp_${peerId}_${sent.id}` };
  } catch (e) {
    const c = errCode(e);
    if (isRevokedError(e)) { await stop(tenantId); await forgetSession(tenantId, c); throw new Error('Telegram sessiyasi bekor qilingan — profilni qayta ulang'); }
    if (/FLOOD_WAIT_(\d+)/.test(c)) throw new Error(`Telegram cheklov qo'ydi: ${c.match(/FLOOD_WAIT_(\d+)/)[1]} soniyadan keyin urinib ko'ring`);
    if (/PEER_FLOOD/.test(c)) throw new Error("Telegram bu profilni spam deb cheklagan (PEER_FLOOD) — keyinroq urinib ko'ring");
    if (/Could not find the input entity|PEER_ID_INVALID|USERNAME_NOT_OCCUPIED/.test(c)) {
      throw new Error("Bu mijozga Telegram profil orqali yozib bo'lmaydi: u avval sizga yozishi kerak");
    }
    if (/USER_IS_BLOCKED|YOU_BLOCKED_USER|USER_PRIVACY_RESTRICTED/.test(c)) throw new Error('Mijoz sizni bloklagan yoki maxfiylik sozlamasi yozishga ruxsat bermaydi');
    console.error(`[Telegram MTProto] Tenant ${tenantId} yuborishda xato:`, c);
    throw new Error('Telegram orqali yuborib bo\'lmadi');
  }
}

/**
 * Telefon raqami bo'yicha Telegram foydalanuvchisini topadi (kompaniya profili
 * kontaktlariga qo'shib). Mijoz hali yozmagan bo'lsa ham unga yozish uchun —
 * amoCRM'dagi "Telegram'da yozish" kabi. Topilmasa null (raqam Telegram'da yo'q
 * yoki mijoz maxfiylik sozlamasida raqam bo'yicha topishni yopgan).
 * Qaytaradi: { telegramId, accessHash, username }
 */
async function findByPhone(tenantId, phone, name) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 9) throw new Error("Telefon raqami noto'g'ri");
  const tg = await withTimeout(getClient(tenantId), 20000, null);
  if (!tg) throw new Error("Telegram profil ulanmagan yoki sessiya tugagan — Integratsiyalar sahifasida qayta ulang");
  const { Api } = lib();
  const bigInt = require('big-integer');
  try {
    const r = await tg.invoke(new Api.contacts.ImportContacts({
      contacts: [new Api.InputPhoneContact({
        clientId: bigInt(Date.now()),
        phone: '+' + digits,
        firstName: String(name || 'Mijoz').replace(/[<>]/g, '').slice(0, 60),
        lastName: ''
      })]
    }));
    const u = r && Array.isArray(r.users) ? r.users[0] : null;
    if (!u || u.bot) return null;
    return { telegramId: String(u.id), accessHash: u.accessHash != null ? String(u.accessHash) : null, username: u.username || null };
  } catch (e) {
    const c = errCode(e);
    if (isRevokedError(e)) { await stop(tenantId); await forgetSession(tenantId, c); throw new Error('Telegram sessiyasi bekor qilingan — profilni qayta ulang'); }
    if (/FLOOD_WAIT_(\d+)/.test(c)) throw new Error(`Telegram cheklov qo'ydi: ${c.match(/FLOOD_WAIT_(\d+)/)[1]} soniyadan keyin urinib ko'ring`);
    console.error(`[Telegram MTProto] Tenant ${tenantId} raqam bo'yicha qidirishda xato:`, c);
    throw new Error("Telegram'da raqam bo'yicha qidirib bo'lmadi");
  }
}

/** Server ishga tushganda: sessiyasi bor barcha kompaniyalarni ulaydi. */
async function startAll(broadcast) {
  broadcastFn = broadcast || broadcastFn;
  const rows = await prisma.companySettings.findMany({
    where: { telegramSessionString: { not: null } },
    select: { tenantId: true }
  }).catch(() => []);
  for (const r of rows) {
    await start(r.tenantId).catch(e => console.warn('[Telegram MTProto] start:', e.message));
  }
}

function setBroadcast(fn) { broadcastFn = fn; }

async function stopAll() {
  // O'chirish jarayoni Telegram javobini kutib osilib qolmasin
  await Promise.race([
    Promise.all([...live.keys()].map(t => stop(t).catch(() => {}))),
    new Promise(r => setTimeout(r, 3000).unref())
  ]);
}

module.exports = {
  start, stop, startAll, stopAll, isLive, getClient, sendMessage, findByPhone, setBroadcast,
  newClient, destroyClient, sealContext, isRevokedError, errCode, withTimeout,
  // testlar uchun
  __handleNewMessage: handleNewMessage, __live: live, SERVICE_USER_IDS
};
