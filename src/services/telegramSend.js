// Mijozga Telegram xabar yuborish — YAGONA yo'l.
// Chaqiruvchilar: /api/telegram/messages (Telegram chat sahifasi) va
// /api/deals/:id/chat/send (sdelka kartochkasidagi chat). Ilgari mantiq faqat
// route ichida edi — sdelka kartochkasi uni takrorlamasligi uchun shu yerga olindi.
//
// Kanal tanlash tartibi (o'zgarmagan):
//   1) Umnico — suhbat Umnico orqali boshlangan bo'lsa (umnicoLeadId)
//   2) Telegram shaxsiy profil (MTProto) — profil ulangan va (mijoz shu profilga
//      yozgan yoki Wazzup yo'q)
//   3) Wazzup24 — kompaniya kaliti bo'lsa
//   4) Telegram bot (TELEGRAM_BOT_TOKEN) — eski zaxira
// Xato bo'lsa `err.status` (400/502) bilan tushunarli matnli Error otiladi.
const prisma = require('../config/database');
const dealSignals = require('./dealSignals');

const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 10000), ...opts });

function fail(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function tempId(prefix) {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
}

function wazzupKeyOf(tenantId, settings) {
  // Kompaniyaning o'z kaliti ustun; env faqat eski bitta-kompaniyali (tenant 1) zaxira
  return settings?.wazzupApiKey
    || (settings?.instagramAccessToken && settings.instagramAccessToken.length === 32 ? settings.instagramAccessToken : null)
    || (tenantId === 1 ? process.env.WAZZUP_API_KEY : null);
}

/** Qaysi kanal orqali ketishini aytadi (UI holat satri uchun ham). null — kanal yo'q. */
async function resolveChannel(tenantId, client, settings) {
  settings = settings || await prisma.companySettings.findFirst({ where: { tenantId } });
  if (client.umnicoLeadId && settings?.umnicoApiToken) return 'umnico';
  const wazzupKey = wazzupKeyOf(tenantId, settings);
  if (settings?.telegramSessionString && (client.telegramAccessHash || !wazzupKey)) return 'mtproto';
  if (wazzupKey) return 'wazzup';
  if (process.env.TELEGRAM_BOT_TOKEN) return 'bot';
  return null;
}

function emit(broadcast, tenantId, clientId, saved) {
  if (!broadcast || !saved) return;
  broadcast({ type: 'telegram_message', tenantId, clientId, message: { ...saved, timestamp: new Date(saved.timestamp).toISOString() } });
}

async function afterSent(tenantId, clientId) {
  dealSignals.markFirstResponse({ tenantId, clientId, via: 'message' }).catch(() => {}); // lid taymeri to'xtaydi
  await prisma.client.update({ where: { id: clientId }, data: { telegramUnreadCount: 0 } }).catch(() => {});
}

/** @returns saqlangan TelegramMessage */
async function sendToClient({ tenantId, client, text, attachmentUrl, attachmentType, broadcast }) {
  text = typeof text === 'string' ? text.slice(0, 4096) : '';
  attachmentUrl = typeof attachmentUrl === 'string' ? attachmentUrl : '';
  if (!text.trim() && !attachmentUrl) throw fail('Xabar matni yoki fayl majburiy');
  // Ilova faqat o'z /uploads faylimiz yoki http(s) manzil (javascript: va boshqalar emas)
  if (attachmentUrl && !/^(https?:\/\/|\/uploads\/)/i.test(attachmentUrl)) throw fail("Ilova manzili noto'g'ri");
  if (!client || client.tenantId !== tenantId) throw fail('Mijoz topilmadi', 404);
  if (!client.telegramId) throw fail("Mijozning Telegram'i bog'lanmagan", 404);

  const recipientId = client.telegramId;
  const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
  const channel = await resolveChannel(tenantId, client, settings);
  const base = { tenantId, text: text || null, recipientId, timestamp: new Date(), isOutgoing: true, clientId: client.id, attachmentType: attachmentType || null, attachmentUrl: attachmentUrl || null };

  if (channel === 'umnico') {
    const { sendUmnicoMessage } = require('../routes/umnico');
    try { await sendUmnicoMessage({ tenantId, clientId: client.id, text }); } catch (e) { throw fail(e.message); }
    const saved = await prisma.telegramMessage.create({ data: { ...base, messageId: tempId('umnico_out'), senderId: 'CRM_BOT' } });
    await afterSent(tenantId, client.id);
    emit(broadcast, tenantId, client.id, saved);
    return saved;
  }

  if (channel === 'mtproto') {
    const tg = require('./telegramMtproto');
    let messageId;
    try { ({ messageId } = await tg.sendMessage({ tenantId, client, text, attachmentUrl })); } catch (e) { throw fail(e.message); }
    // Telegram'dan qaytgan "chiquvchi" hodisa shu ID bilan bizdan OLDIN saqlagan bo'lishi mumkin
    let saved = await prisma.telegramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } } });
    if (!saved) {
      saved = await prisma.telegramMessage.create({ data: { ...base, messageId, senderId: 'CRM' } }).catch((e) => {
        if (e.code !== 'P2002') throw e;
        return prisma.telegramMessage.findUnique({ where: { tenantId_messageId: { tenantId, messageId } } });
      });
      emit(broadcast, tenantId, client.id, saved);
    }
    await afterSent(tenantId, client.id);
    return saved;
  }

  if (channel === 'wazzup') {
    const key = wazzupKeyOf(tenantId, settings);
    const messageId = tempId('out_tg');
    const saved = await prisma.telegramMessage.create({ data: { ...base, messageId, senderId: 'CRM_BOT' } });
    try {
      const channels = await (await fetchT('https://api.wazzup24.com/v3/channels', { headers: { Authorization: `Bearer ${key}` } })).json();
      const tgChannel = Array.isArray(channels) ? (channels.find(c => (c.transport === 'telegram' || c.transport === 'tgapi') && c.state === 'active') || channels[0]) : null;
      if (!tgChannel) throw fail('Faol Wazzup Telegram kanali topilmadi.');
      // Wazzup v3: ilova contentUri orqali ("type" yuborilmaydi)
      const payload = { channelId: tgChannel.channelId, chatId: recipientId, chatType: 'telegram', crmMessageId: messageId };
      if (attachmentUrl) { payload.contentUri = attachmentUrl; if (text) payload.text = text; } else payload.text = text;
      const sendRes = await fetchT('https://api.wazzup24.com/v3/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(payload)
      });
      const result = await sendRes.json().catch(() => ({}));
      if (sendRes.status >= 400 || (result && result.error)) throw fail((result && result.error) || 'Wazzup xabarni yubormadi');
    } catch (e) {
      await prisma.telegramMessage.delete({ where: { id: saved.id } }).catch(() => {});
      if (e.status) throw e;
      console.error('[Telegram/Wazzup] yuborishda xato:', e.message);
      throw fail("Wazzup'ga ulanib bo'lmadi", 502);
    }
    await afterSent(tenantId, client.id);
    emit(broadcast, tenantId, client.id, saved);
    return saved;
  }

  if (channel === 'bot') {
    const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
    const saved = await prisma.telegramMessage.create({ data: { ...base, messageId: tempId('out_tg'), senderId: 'CRM_BOT' } });
    try {
      let method = 'sendMessage';
      let payload = { chat_id: recipientId, text: text || '' };
      if (attachmentUrl) {
        const isImg = attachmentType === 'image';
        method = isImg ? 'sendPhoto' : 'sendDocument';
        payload = { chat_id: recipientId, caption: text || '', [isImg ? 'photo' : 'document']: attachmentUrl };
      }
      const r = await fetchT(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const result = await r.json().catch(() => ({}));
      if (!r.ok || !result.ok) {
        console.error('[Telegram Bot] xato:', result && result.description);
        throw fail('Telegram bot xabarni yubormadi');
      }
    } catch (e) {
      await prisma.telegramMessage.delete({ where: { id: saved.id } }).catch(() => {});
      if (e.status) throw e;
      throw fail("Telegram'ga ulanib bo'lmadi", 502);
    }
    await afterSent(tenantId, client.id);
    emit(broadcast, tenantId, client.id, saved);
    return saved;
  }

  // Hech qanday kanal ulanmagan — xabar "yuborildi" deb ko'rsatilmaydi
  throw fail("Telegram ulanmagan: Integratsiyalar sahifasida Telegram profilni ulang");
}

module.exports = { sendToClient, resolveChannel };
