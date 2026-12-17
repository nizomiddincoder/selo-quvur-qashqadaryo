const express = require('express');

const router = express.Router();
const prisma = require('../config/database');
const { protect, requireSection, requirePermission } = require('../middleware/auth');

// GET /api/telegram/clients
router.get('/clients', protect, requireSection('telegram'), async (req, res) => {
  try {
    const clients = await prisma.client.findMany({
      where: { telegramId: { not: null }, tenantId: req.user.tenantId },
      include: {
        telegramMessages: {
          orderBy: { timestamp: 'desc' },
          take: 1
        }
      },
      orderBy: { updatedAt: 'desc' },
      take: 3000 // safety cap — this list only grows over time otherwise
    });
    res.json(clients);
  } catch (error) {
    console.error('Error fetching telegram clients:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/telegram/messages/:clientId
router.get('/messages/:clientId', protect, requireSection('telegram'), async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    const client = await prisma.client.findFirst({ where: { id: clientId, tenantId: req.user.tenantId } });
    if (!client) return res.status(404).json({ error: 'Client not found' });

    // Reset unread count when opening the chat
    await prisma.client.update({
      where: { id: clientId },
      data: { telegramUnreadCount: 0 }
    }).catch(err => console.error('Error resetting telegram unread count:', err));

    // Fetch the most recent 500 messages (long-running chats can otherwise
    // grow to thousands of rows, slowing this endpoint down over time),
    // then reverse back to chronological order for the client.
    const messages = await prisma.telegramMessage.findMany({
      where: { clientId, tenantId: req.user.tenantId },
      orderBy: { timestamp: 'desc' },
      take: 500
    });
    res.json(messages.reverse());
  } catch (error) {
    console.error('Error fetching telegram messages:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/telegram/messages - Send Telegram reply
// Instagram /messages bilan bir xil: bo'lim + "telegram.send" amal ruxsati.
// Kanal tanlash va saqlash — src/services/telegramSend.js (sdelka kartochkasi chati ham shuni ishlatadi).
router.post('/messages', protect, requireSection('telegram'), requirePermission('telegram.send'), async (req, res) => {
  try {
    const client = await prisma.client.findFirst({ where: { id: Number(req.body.clientId) || 0, tenantId: req.user.tenantId } });
    if (!client || !client.telegramId) return res.status(404).json({ error: 'Mijoz yoki uning Telegram chati topilmadi' });
    const saved = await require('../services/telegramSend').sendToClient({
      tenantId: req.user.tenantId, client,
      text: req.body.text, attachmentUrl: req.body.attachmentUrl, attachmentType: req.body.attachmentType,
      broadcast: req.app.get('broadcast')
    });
    res.json(saved);
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Error sending telegram message:', error);
    res.status(500).json({ error: 'Failed to send telegram message' });
  }
});

// POST /api/telegram/update-client
// F-16: chat sahifasidan mijoz kartasini tahrirlash — "clients.edit"
// ruxsati, maydon turi va uzunligi cheklanadi (ism ichidagi < > olinadi).
// undefined — maydon yuborilmagan; null — tur noto'g'ri (400).
function _chatClientField(v, max, stripTags) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  let s = String(v).trim();
  if (stripTags) s = s.replace(/[<>]/g, '');
  return s.slice(0, max);
}

router.post('/update-client', protect, requireSection('telegram'), requirePermission('clients.edit'), async (req, res) => {
  try {
    const { clientId } = req.body;
    const name = _chatClientField(req.body.name, 200, true);
    const phone = _chatClientField(req.body.phone, 50);
    const email = _chatClientField(req.body.email, 200);
    const city = _chatClientField(req.body.city, 100);
    const notes = _chatClientField(req.body.notes, 5000);
    if ([name, phone, email, city, notes].includes(null)) {
      return res.status(400).json({ error: "Maydon turi noto'g'ri" });
    }

    const existing = await prisma.client.findFirst({ where: { id: Number(clientId), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ error: 'Client not found' });

    const client = await prisma.client.update({
      where: { id: Number(clientId) },
      data: {
        ...(name ? { name } : {}),
        ...(phone !== undefined ? { phone: phone || null } : {}),
        ...(email !== undefined ? { email: email || null } : {}),
        ...(city !== undefined ? { city: city || null } : {}),
        ...(notes !== undefined ? { notes: notes || null } : {})
      }
    });

    res.json(client);
  } catch (error) {
    console.error('Error updating client:', error);
    res.status(500).json({ error: 'Mijoz ma\'lumotlarini saqlashda xatolik yuz berdi' });
  }
});

// POST /api/telegram/upload-base64
const fs = require('fs');
const path = require('path');

router.post('/upload-base64', protect, requireSection('telegram'), async (req, res) => {
  try {
    const { base64Data, fileName } = req.body;
    if (!base64Data) {
      return res.status(400).json({ error: 'Fayl ma\'lumotlari (base64) topilmadi' });
    }

    const buffer = Buffer.from(base64Data, 'base64');
    const uploadsDir = require('../config/persistentDir').UPLOADS_DIR;
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    // Faqat xavfsiz fayl kengaytmalariga ruxsat — aks holda .html/.svg kabi
    // fayllar yuklab, keyin ularga to'g'ridan-to'g'ri havola orqali kirilsa
    // stored-XSS xavfi tug'iladi.
    const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.mp3', '.ogg', '.mp4', '.doc', '.docx'];
    let ext = path.extname(fileName || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) ext = '.jpg';
    // SECURITY: mazmun kengaytmaga mos bo'lishi shart (ichida HTML bo'lgan
    // "rasm.jpg" o'tmaydi). Nom taxmin qilib bo'lmaydigan UUID — fayl
    // tashqi xizmat (Wazzup) yuklab olishi uchun ochiq URL'da turadi,
    // shuning uchun manzilning o'zi maxfiy bo'lishi kerak (ilgari
    // vaqt + 0..9999 edi, ya'ni ketma-ket sanab topish mumkin edi).
    if (!require('../utils/fileSniff').matchesExtension(buffer, ext)) {
      return res.status(400).json({ error: 'Fayl turi kengaytmasiga mos emas' });
    }
    const newFileName = `tg_${require('crypto').randomUUID()}${ext}`;
    const filePath = path.join(uploadsDir, newFileName);

    fs.writeFileSync(filePath, buffer);

    // Host sarlavhasiga tayanmaslik uchun PUBLIC_BASE_URL afzal (sarlavhani
    // so'rov yuboruvchi o'zgartira oladi — saqlanadigan URL buzilmasin).
    const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const fileUrl = `${baseUrl}/uploads/${newFileName}`;
    res.json({ fileUrl });
  } catch (error) {
    console.error('Error uploading base64 file:', error);
    res.status(500).json({ error: 'Fayl yuklashda xatolik yuz berdi' });
  }
});

module.exports = router;
