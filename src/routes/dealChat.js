// SDELKA KARTOCHKASIDAGI CHAT (amoCRM kabi): sdelka mijozining Telegram (va
// Instagram) yozishmalari shu sdelka ichida; Telegram'ga javob shu yerdan.
//   GET  /api/deals/:id/chat                — yozishmalar + kanal holati
//   POST /api/deals/:id/chat/send           — Telegram'ga yuborish (telegramSend servisi)
//   POST /api/deals/:id/chat/link-telegram  — mijoz hali yozmagan bo'lsa, telefon raqami
//                                             bo'yicha Telegram'ini topib bog'lash (MTProto)
// Ruxsat: sdelkaga kirish huquqi (egalik qoidasi). Yuborish/bog'lash — qo'shimcha
// "telegram.send" amali. Modul: tarifda 'telegram' bo'lishi shart.
const express = require('express');
const prisma = require('../config/database');
const edition = require('../config/edition');
const { protect, hasPermission } = require('../middleware/auth');
const { loadAccessibleDeal } = require('../utils/dealAccess');
const telegramSend = require('../services/telegramSend');

const router = express.Router();
// protect har bir yo'lda alohida: router.use(protect) /api/deals ostidagi BARCHA so'rovlarga ta'sir qilardi

const CLIENT_SELECT = {
  id: true, tenantId: true, name: true, phone: true, phone2: true,
  telegramId: true, telegramUsername: true, telegramAccessHash: true, telegramUnreadCount: true, umnicoLeadId: true,
  instagramId: true, instagramUsername: true
};

async function loadDealClient(req, res) {
  const deal = await loadAccessibleDeal(req.params.id, req.user, { clientId: true });
  if (!deal) { res.status(404).json({ message: 'Sdelka topilmadi' }); return null; }
  const client = deal.clientId
    ? await prisma.client.findFirst({ where: { id: deal.clientId, tenantId: req.user.tenantId }, select: CLIENT_SELECT })
    : null;
  return { deal, client };
}

function guardSend(req, res) {
  if (!edition.hasModule('telegram')) { res.status(403).json({ message: 'Telegram tarifingizga kirmaydi' }); return false; }
  if (!hasPermission(req.user, 'telegram.send')) { res.status(403).json({ message: "Telegram'ga yozish ruxsatingiz yo'q", permission: 'telegram.send' }); return false; }
  return true;
}

async function chatState(req, client) {
  const tenantId = req.user.tenantId;
  const module = edition.hasModule('telegram');
  const settings = await prisma.companySettings.findFirst({ where: { tenantId } });
  const profileConnected = !!(settings && settings.telegramSessionString);
  const canSend = module && hasPermission(req.user, 'telegram.send');
  const linked = !!(client && client.telegramId);
  const channel = linked ? await telegramSend.resolveChannel(tenantId, client, settings) : null;
  const via = { mtproto: 'Telegram profil', wazzup: 'Wazzup', umnico: 'Umnico', bot: 'Telegram bot' }[channel] || null;
  return {
    module, canSend, linked, via,
    username: client ? client.telegramUsername : null,
    // Raqam bo'yicha topish — faqat shaxsiy profil (MTProto) ulangan bo'lsa ishlaydi
    canLink: canSend && !linked && profileConnected && !!(client && (client.phone || client.phone2)),
    profileConnected
  };
}

router.get('/:id/chat', protect, async (req, res, next) => {
  try {
    const ctx = await loadDealClient(req, res);
    if (!ctx) return;
    const { client } = ctx;
    if (!client) return res.json({ client: null, telegram: await chatState(req, null), messages: [] });
    const tenantId = req.user.tenantId;
    const [tg, ig] = await Promise.all([
      prisma.telegramMessage.findMany({ where: { tenantId, clientId: client.id }, select: { id: true, text: true, isOutgoing: true, timestamp: true, attachmentType: true, attachmentUrl: true }, orderBy: { timestamp: 'desc' }, take: 150 }),
      edition.hasModule('instagram')
        ? prisma.instagramMessage.findMany({ where: { tenantId, clientId: client.id }, select: { id: true, text: true, isOutgoing: true, timestamp: true, attachmentType: true, attachmentUrl: true }, orderBy: { timestamp: 'desc' }, take: 50 })
        : []
    ]);
    const messages = [
      ...tg.map(m => ({ ...m, channel: 'telegram' })),
      ...ig.map(m => ({ ...m, channel: 'instagram' }))
    ].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    // Kartochkada chat ochildi — o'qilgan deb belgilanadi
    if (req.query.read === '1' && client.telegramUnreadCount) {
      await prisma.client.update({ where: { id: client.id }, data: { telegramUnreadCount: 0 } }).catch(() => {});
    }
    res.json({
      client: { id: client.id, name: client.name, phone: client.phone || client.phone2, telegramUsername: client.telegramUsername, instagramUsername: client.instagramUsername, unread: client.telegramUnreadCount || 0 },
      telegram: await chatState(req, client),
      messages
    });
  } catch (e) { next(e); }
});

router.post('/:id/chat/send', protect, async (req, res, next) => {
  try {
    if (!guardSend(req, res)) return;
    const ctx = await loadDealClient(req, res);
    if (!ctx) return;
    if (!ctx.client) return res.status(400).json({ message: 'Sdelkaga mijoz biriktirilmagan' });
    const saved = await telegramSend.sendToClient({
      tenantId: req.user.tenantId, client: ctx.client,
      text: req.body.text, attachmentUrl: req.body.attachmentUrl, attachmentType: req.body.attachmentType,
      broadcast: req.app.get('broadcast')
    });
    // Sdelka tarixida ham ko'rinsin (kim, qachon yozgani)
    await prisma.activityLog.create({
      data: { tenantId: req.user.tenantId, dealId: ctx.deal.id, userId: req.user.id, action: 'TELEGRAM_SENT', details: String(saved.text || '[fayl]').slice(0, 300) }
    }).catch(() => {});
    res.json({ message: { ...saved, channel: 'telegram' } });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ message: e.message });
    next(e);
  }
});

router.post('/:id/chat/link-telegram', protect, async (req, res, next) => {
  try {
    if (!guardSend(req, res)) return;
    const ctx = await loadDealClient(req, res);
    if (!ctx) return;
    const { client } = ctx;
    if (!client) return res.status(400).json({ message: 'Sdelkaga mijoz biriktirilmagan' });
    if (client.telegramId) return res.json({ linked: true, username: client.telegramUsername });
    const phone = client.phone || client.phone2;
    if (!phone) return res.status(400).json({ message: "Mijozning telefon raqami yo'q" });
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId }, select: { telegramSessionString: true } });
    if (!settings || !settings.telegramSessionString) {
      return res.status(400).json({ message: "Raqam bo'yicha topish uchun Integratsiyalar → Telegram'da kompaniya profilini ulang" });
    }
    let found;
    try { found = await require('../services/telegramMtproto').findByPhone(req.user.tenantId, phone, client.name); }
    catch (e) { return res.status(400).json({ message: e.message }); }
    if (!found) return res.status(404).json({ message: "Bu raqam Telegram'da topilmadi yoki mijoz raqam bo'yicha topishni yopgan" });
    // Shu Telegram akkaunt boshqa mijozga bog'langan bo'lsa — dublikat yaratilmaydi
    const other = await prisma.client.findFirst({ where: { tenantId: req.user.tenantId, telegramId: found.telegramId, NOT: { id: client.id } }, select: { id: true, name: true } });
    if (other) return res.status(409).json({ message: `Bu Telegram akkaunt boshqa mijozga bog'langan: ${other.name} (#${other.id})`, clientId: other.id });
    await prisma.client.update({
      where: { id: client.id },
      data: { telegramId: found.telegramId, telegramAccessHash: found.accessHash, telegramUsername: found.username || client.telegramUsername }
    });
    res.json({ linked: true, username: found.username });
  } catch (e) { next(e); }
});

module.exports = router;
