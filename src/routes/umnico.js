const express = require('express');
// Tashqi API'larga timeout bilan so'rov (ilgari timeout yo'q edi — provayder osilsa webhook/yuborish osilardi, audit I-15/I-18)
const fetchT = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(Number(process.env.EXTERNAL_API_TIMEOUT_MS) || 10000), ...opts });

const router = express.Router();
const prisma = require('../config/database');
const { protect, requireSection, requirePermission } = require('../middleware/auth');

// ═══════════════════════════════════════════════════════════════════════
// UMNICO (umnico.com) — Instagram/Telegram agregatori, Wazzup24'ga muqobil.
//
// Har bir kompaniya (tenant) o'zining Umnico shaxsiy kabinetida shu
// manzilni ("Integratsiyalar" sahifasida ko'rsatiladi) webhook sifatida
// qo'shadi: https://<domen>/api/umnico/webhook/<Tenant.webhookToken>
// Token orqali qaysi kompaniyaga tegishli ekani aniqlanadi — Wazzup/1C/
// Telefoniya bilan bir xil, allaqachon sinovdan o'tgan naqsh.
//
// MUHIM ESLATMA (kod yozilgan payt): Umnico'ning ochiq hujjatlari
// (api.umnico.com/docs/en) webhook konvertining ENG TASHQI qatlamini
// aniq ko'rsatmaydi — faqat "type, accountId, entity-specific id, va
// to'liq entity obyekti" deb yozilgan. Shu sababli quyidagi
// extractMessageEntity() bir nechta ehtimoliy joylashuvni (to'g'ridan-
// to'g'ri body, body.message, body.data, body.entity) sinab ko'radi va
// har doim xom body'ni loglaydi — birinchi haqiqiy xabar kelganda
// loglardan aniq maydon nomlarini tasdiqlab, kerak bo'lsa bir joyni
// moslashtirish kifoya qiladi.
// ═══════════════════════════════════════════════════════════════════════

async function resolveWebhookTenantId(token) {
  if (!token) return null;
  try {
    const tenant = await prisma.tenant.findUnique({ where: { webhookToken: token } });
    if (tenant) return tenant.id;
  } catch (e) {}
  return null;
}

// Umnico "sa.type" (social account turi) qiymati aniq hujjatlashtirilmagan
// (masalan "instagram" yoki "instagram_business" bo'lishi mumkin) — shuning
// uchun qat'iy tenglik emas, moslikni (includes) tekshiramiz.
function detectChannel(saType) {
  const t = String(saType || '').toLowerCase();
  if (t.includes('instagram')) return 'instagram';
  if (t.includes('telegram')) return 'telegram';
  return null;
}

// Webhook konvertining qaysi qatlamida haqiqiy Message obyekti (sa/sender/
// message maydonlari bilan) joylashganini topishga harakat qiladi.
function extractMessageEntity(body) {
  if (!body || typeof body !== 'object') return null;
  const candidates = [body, body.message, body.data, body.entity, body.payload];
  for (const c of candidates) {
    if (c && typeof c === 'object' && (c.sa || c.sender || c.source)) return c;
  }
  return null;
}

// POST /api/umnico/webhook/:token — Umnico'dan kelgan barcha hodisalar
// (yangi xabar, izoh va h.k.) shu yerga tushadi.
router.post('/webhook/:token', async (req, res) => {
  // Webhook har doim tezda 200 qaytarishi kerak — aks holda Umnico qayta-
  // qayta urinib, navbatni to'ldirib yuboradi. Shu sababli ichkarida qanday
  // xato bo'lishidan qat'iy nazar, javob har doim 200 bo'ladi (xato faqat
  // serverda loglanadi).
  try {
    const tenantId = await resolveWebhookTenantId(req.params.token);
    if (!tenantId) {
      console.warn('[Umnico Webhook] Noto\'g\'ri yoki topilmagan token bilan so\'rov rad etildi');
      return res.sendStatus(200);
    }

    // Diagnostika uchun: birinchi haqiqiy test xabari kelganda, aynan shu
    // qatorni Railway loglaridan topib, quyidagi extractMessageEntity/
    // maydon nomlarini kerak bo'lsa moslashtiramiz.
    console.log(`[Umnico Webhook] Tenant ${tenantId} — body:`, require('../utils/logSafe').rawPayload(req.body));

    // Faqat kiruvchi xabar/izoh hodisalari bilan ishlaymiz — lead.created,
    // customer.changed kabi boshqa hodisa turlarini e'tiborsiz qoldiramiz.
    // `type` maydoni umuman bo'lmasa (noma'lum konvert shakli), baribir
    // pastdagi entity ajratishga harakat qilamiz (defensiv yondashuv).
    const eventType = req.body?.type || '';
    if (eventType && eventType !== 'message.incoming') {
      return res.sendStatus(200);
    }

    const entity = extractMessageEntity(req.body);
    if (!entity) {
      console.warn('[Umnico Webhook] Xabar obyekti topilmadi, body strukturasi kutilganidek emas.');
      return res.sendStatus(200);
    }

    // Faqat kiruvchi xabarlarni saqlaymiz (o'zimiz yuborganlarni emas —
    // ular allaqachon yuborish paytida saqlanadi, qayta yozib qo'ymaslik uchun).
    if (entity.incoming === false) return res.sendStatus(200);

    const channel = detectChannel(entity.sa?.type);
    if (!channel) {
      console.warn('[Umnico Webhook] Noma\'lum kanal turi:', entity.sa?.type);
      return res.sendStatus(200);
    }

    const isComment = entity.source?.type === 'comment';
    const socialId = entity.sender?.socialId || entity.sender?.id ? String(entity.sender?.socialId || entity.sender?.id) : null;
    if (!socialId) {
      console.warn('[Umnico Webhook] Yuboruvchi ID topilmadi.');
      return res.sendStatus(200);
    }

    const leadId = req.body?.leadId || entity.leadId || null;
    const sourceId = entity.source?.realId != null ? String(entity.source.realId) : (entity.source?.id != null ? String(entity.source.id) : null);

    const text = entity.message?.text || '';
    const firstAttachment = Array.isArray(entity.message?.attachments) ? entity.message.attachments[0] : null;
    const attachmentType = firstAttachment?.type || null;
    const attachmentUrl = firstAttachment?.url || null;
    const senderName = entity.sender?.login || `Umnico Lead (${socialId})`;
    const timestamp = entity.datetime ? new Date(Number(entity.datetime)) : new Date();

    // messageId — Umnico'nikini boshqa manbalardan (Wazzup, native API)
    // ajratish uchun prefikslab saqlaymiz.
    const rawMessageId = entity.messageId || entity.customId || `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const messageId = `umnico_${rawMessageId}`;

    const clientField = channel === 'instagram' ? 'instagramId' : 'telegramId';
    const usernameField = channel === 'instagram' ? 'instagramUsername' : 'telegramUsername';

    let client = await prisma.client.findFirst({ where: { [clientField]: socialId, tenantId } });
    if (!client) {
      try {
        client = await prisma.client.create({
          data: {
            tenantId,
            name: senderName,
            [clientField]: socialId,
            [usernameField]: entity.sender?.login || null,
            notes: isComment
              ? `${channel === 'instagram' ? 'Instagram' : 'Telegram'} izoh (Umnico) orqali yangi murojaat.`
              : `${channel === 'instagram' ? 'Instagram' : 'Telegram'} (Umnico) orqali yangi murojaat.`
          }
        });
      } catch (createErr) {
        if (createErr.code === 'P2002') {
          client = await prisma.client.findFirst({ where: { [clientField]: socialId, tenantId } });
        } else {
          throw createErr;
        }
      }
    }
    if (!client) {
      console.error('[Umnico Webhook] Mijoz yaratib/topib bo\'lmadi, xabar saqlanmadi.');
      return res.sendStatus(200);
    }

    // Suhbatni Umnico tomonida qaysi lead/kanal ostida yuritayotganini
    // eslab qolamiz — javob yuborishda shunga murojaat qilinadi.
    if (leadId || sourceId) {
      await prisma.client.update({
        where: { id: client.id },
        data: {
          ...(leadId ? { umnicoLeadId: Number(leadId) } : {}),
          ...(sourceId ? { umnicoSourceId: sourceId } : {})
        }
      }).catch(err => console.error('[Umnico Webhook] Client umnico id yangilashda xato:', err.message));
    }

    const messageModel = channel === 'instagram' ? prisma.instagramMessage : prisma.telegramMessage;
    const uniqueWhere = { tenantId_messageId: { tenantId, messageId } };

    const existing = await messageModel.findUnique({ where: uniqueWhere }).catch(() => null);
    if (existing) return res.sendStatus(200); // Umnico bir hodisani qayta yuborishi mumkin — dublikat qo'shmaymiz.

    await messageModel.create({
      data: {
        tenantId,
        messageId,
        text,
        senderId: socialId,
        recipientId: 'CRM',
        timestamp,
        isOutgoing: false,
        clientId: client.id,
        attachmentType,
        attachmentUrl,
        ...(channel === 'instagram' ? { isComment } : {})
      }
    });

    await prisma.client.update({
      where: { id: client.id },
      data: channel === 'instagram'
        ? { instagramUnreadCount: { increment: 1 } }
        : { telegramUnreadCount: { increment: 1 } }
    }).catch(() => {});

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({
        type: channel === 'instagram' ? 'instagram_message' : 'telegram_message',
        clientId: client.id,
        tenantId,
        message: { text, isComment, attachmentType, attachmentUrl, timestamp: timestamp.toISOString() }
      });
    }

    return res.sendStatus(200);
  } catch (error) {
    console.error('[Umnico Webhook] Kutilmagan xato:', error);
    return res.sendStatus(200);
  }
});

// GET — Umnico ba'zan webhook manzilini ro'yxatdan o'tkazishdan oldin
// oddiy GET bilan tekshirib ko'rishi mumkin (boshqa integratsiyalar kabi).
router.get('/webhook/:token?', async (req, res) => {
  const tenantId = await resolveWebhookTenantId(req.params.token);
  if (!tenantId) return res.sendStatus(401);
  return res.status(200).send('OK');
});

// POST /api/umnico/send — CRM ichidan Umnico orqali javob yuborish.
// telegramChat.js/instagram.js'ning yuborish endpointlari shu funksiyani
// chaqiradi (agar kompaniyada Umnico ulangan bo'lsa).
async function sendUmnicoMessage({ tenantId, clientId, text }) {
  const [settings, client] = await Promise.all([
    prisma.companySettings.findFirst({ where: { tenantId } }),
    prisma.client.findFirst({ where: { id: clientId, tenantId } })
  ]);

  if (!settings?.umnicoApiToken) throw new Error("Umnico ulanmagan (API token kiritilmagan)");
  if (!client) throw new Error('Mijoz topilmadi');
  if (!client.umnicoLeadId) throw new Error("Bu mijoz bilan suhbat Umnico orqali boshlanmagan — hozircha shu orqali javob yuborib bo'lmaydi");

  const body = {
    message: { text },
    ...(client.umnicoSourceId ? { source: client.umnicoSourceId } : {}),
    ...(settings.umnicoUserId ? { userId: settings.umnicoUserId } : {})
  };

  const resp = await fetchT(`https://api.umnico.com/v1.3/messaging/${client.umnicoLeadId}/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${settings.umnicoApiToken}`
    },
    body: JSON.stringify(body)
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    console.error('[Umnico Send] API xato:', resp.status, errText.slice(0, 500));
    throw new Error(`Umnico xabar yubormadi (${resp.status})`);
  }

  return resp.json().catch(() => ({}));
}

// F-16: /api/instagram/messages bilan bir xil bo'lim + amal ruxsati.
router.post('/send', protect, requireSection('instagram'), requirePermission('instagram.send'), async (req, res, next) => {
  try {
    const { clientId, text } = req.body;
    if (!clientId || typeof text !== 'string' || !text.trim() || text.length > 4096) {
      return res.status(400).json({ message: 'clientId va text majburiy' });
    }
    await sendUmnicoMessage({ tenantId: req.user.tenantId, clientId: Number(clientId), text: text.trim() });
    res.json({ success: true });
  } catch (error) {
    if (error.message) return res.status(400).json({ message: error.message });
    next(error);
  }
});

router.sendUmnicoMessage = sendUmnicoMessage;
module.exports = router;
