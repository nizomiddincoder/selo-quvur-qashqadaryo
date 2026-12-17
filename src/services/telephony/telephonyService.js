const prisma = require('../../config/database');
const TelephonyProviderFactory = require('./providerFactory');
const config = require('./config');

// ── TARIF: "Telefoniya AI tahlili" ────────────────────────────────
// Narxlar jadvalida bu Premium imkoniyati (Boshlang'ich va Standart
// uchun "—"). edition.js'da `telephonyAi` moduli e'lon qilingan edi,
// lekin butun kod bazasida bir marta ham tekshirilmagan: telefoniya
// yoqilgan har qanday tarifda GEMINI_API_KEY topilsa, tahlil o'z-o'zidan
// ishlab ketaverardi. Demo'da edition.js yo'q — u yerda hamma narsa ochiq.
let _edition;
try { _edition = require('../../config/edition'); }
catch (e) { _edition = { hasModule: () => true }; }
const telephonyAiYoqilganmi = () => _edition.hasModule('telephonyAi');

// In-Memory Webhook Deduplication / Idempotency Cache (expires in 10 minutes)
const idempotencyCache = new Map();

// Kalit tenant bo'yicha ajratiladi (bir kompaniyaning callId'si boshqasinikini
// "dublikat" deb yutib yubormasin) va yozuvlar haqiqatan 10 daqiqada eskiradi.
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
function isDuplicateWebhook(callId, event, tenantId) {
  if (!callId) return false;
  const now = Date.now();
  const key = `${tenantId}:${callId}:${event || 'all'}`;
  const seen = idempotencyCache.get(key);
  if (seen && now - seen < IDEMPOTENCY_TTL_MS) return true;
  idempotencyCache.set(key, now);
  if (idempotencyCache.size > 500) {
    for (const [k, ts] of idempotencyCache.entries()) {
      if (now - ts >= IDEMPOTENCY_TTL_MS) idempotencyCache.delete(k);
    }
  }
  return false;
}

/**
 * Structured Telephony Security & Audit Logger
 */
function logTelephonyEvent(action, meta = {}) {
  const safeMeta = { ...meta };
  // Redact secrets/passwords if present
  delete safeMeta.password;
  delete safeMeta.secret;
  delete safeMeta.token;
  
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    service: 'telephony',
    action: `telephony.${action}`,
    ...safeMeta
  }));
}

/**
 * Shu korxonaning telefoniya sozlamasini o'qiydi.
 * Adapter aynan shu kalitlar bilan ishlaydi — global env emas.
 */
async function korxonaTelefoniya(tenantId) {
  try {
    const prisma = require('../../config/database');
    const cs = await prisma.companySettings.findFirst({
      where: { tenantId },
      select: {
        telephonyProvider: true, telephonyDomain: true, telephonyApiKey: true,
        telephonyApiSecret: true, telephonyExtension: true, telephonyCallUrl: true
      }
    });
    return cs || {};
  } catch (e) {
    return {};
  }
}

class TelephonyService {
  /**
   * Automatic Customer Matching Engine
   * Searches Client & Contact databases for caller phone number.
   */
  static async matchCustomerByPhone(phoneNumber, tenantId) {
    if (!phoneNumber) return null;
    const cleanPhone = phoneNumber.replace(/[^\d+]/g, '');
    if (!cleanPhone || cleanPhone.length < 6) return null;

    try {
      // 1. Search in Client model
      const client = await prisma.client.findFirst({
        where: {
          tenantId,
          OR: [
            { phone: { contains: cleanPhone } },
            { companyPhone: { contains: cleanPhone } }
          ]
        }
      });

      // SECURITY/CORRECTNESS: previously this returned immediately here with
      // no dealId at all — since almost every real caller already has a
      // Client record, the call almost never got linked to their actual
      // Deal card no matter how many deals they had. Now, once a client is
      // known, we always also look up their most relevant open Deal so the
      // call log — and the AI analysis built on top of it — lands on the
      // right deal card, not just the bare client.
      if (client) {
        const clientDeal = await prisma.deal.findFirst({
          where: { tenantId, clientId: client.id },
          orderBy: [{ updatedAt: 'desc' }]
        });
        return {
          type: clientDeal ? 'deal' : 'client',
          record: clientDeal || client,
          id: client.id,
          dealId: clientDeal ? clientDeal.id : null,
          name: client.name
        };
      }

      // 2. Client yo'q — Deal orqali qidiramiz (driverPhone yoki bog'langan
      // mijozning telefoni orqali, masalan mijoz hali Client sifatida
      // saqlanmagan bo'lishi mumkin)
      const deal = await prisma.deal.findFirst({
        where: {
          tenantId,
          OR: [
            { driverPhone: { contains: cleanPhone } },
            { client: { phone: { contains: cleanPhone } } },
            { client: { companyPhone: { contains: cleanPhone } } }
          ]
        },
        include: { client: true },
        orderBy: [{ updatedAt: 'desc' }]
      });
      if (deal) {
        return {
          type: 'deal',
          record: deal,
          id: deal.clientId || null,
          dealId: deal.id,
          name: deal.client?.name || deal.productName || deal.title || `Sdelka #${deal.id}`
        };
      }

      return null;
    } catch (e) {
      console.error('[Telephony Service] Customer Match Error:', e.message);
      return null;
    }
  }

  /**
   * Kiruvchi qo'ng'iroq CRM'dagi hech bir mijozga mos kelmasa — yangi
   * Client + Deal yaratadi, shu tashkilotning standart voronkasi va uning
   * birinchi bosqichiga joylashtirib (deals.js'dagi xuddi shu mantiq).
   * Operator qo'ng'iroqni ko'rgan zahoti tayyor sdelka kartochkasi bilan
   * ishlay oladi — telefon raqami allaqachon to'ldirilgan bo'ladi.
   */
  static async _autoCreateLeadFromCall(phoneNumber, tenantId) {
    const client = await prisma.client.create({
      data: {
        tenantId,
        name: phoneNumber,
        phone: phoneNumber,
        notes: 'Telefon orqali kiruvchi qo\'ng\'iroq — avtomatik yaratilgan lead.'
      }
    });

    let pipeline = await prisma.pipeline.findFirst({ where: { tenantId, isDefault: true } });
    if (!pipeline) pipeline = await prisma.pipeline.findFirst({ where: { tenantId } });

    let stage = null;
    if (pipeline) {
      stage = await prisma.pipelineStage.findFirst({
        where: { tenantId, pipelineId: pipeline.id },
        orderBy: { order: 'asc' }
      });
    }

    const deal = await prisma.deal.create({
      data: {
        tenantId,
        productName: 'Telefon orqali murojaat',
        clientId: client.id,
        pipelineId: pipeline ? pipeline.id : null,
        stageId: stage ? stage.id : null,
        source: 'phone'
      }
    });

    logTelephonyEvent('lead.auto_created', { clientId: client.id, dealId: deal.id, phone: phoneNumber });

    return { type: 'deal', record: deal, id: client.id, dealId: deal.id, name: client.name };
  }

  /**
   * Process Incoming Webhook Event with Provider Adapter & Customer Matching
   */
  static async processWebhook(req, providerOverride = null, tenantId = 1) {
    const sozlama = await korxonaTelefoniya(tenantId);
    const adapter = TelephonyProviderFactory.getAdapter(providerOverride || sozlama.telephonyProvider, sozlama);

    // 1. Webhook Signature Verification
    if (config.signatureValidationEnabled && config.webhookSecret) {
      const isValid = adapter.verifyWebhookSignature(req, config.webhookSecret);
      if (!isValid) {
        logTelephonyEvent('webhook.failed', { reason: 'invalid_signature' });
        throw new Error('Invalid Webhook Signature');
      }
    }

    // 2. Payload Normalization
    const normalized = adapter.normalizeWebhookPayload(req.body);
    const broadcast = req.app?.get('broadcast');
    return this.ingestNormalizedCall(normalized, tenantId, adapter.name, broadcast);
  }

  /**
   * Shared ingestion pipeline — takes an already-normalized call (from a
   * push webhook OR a pulled/polled provider like Moizvonki) and runs the
   * exact same matching, upsert, broadcast and AI-analysis steps either way.
   */
  static async ingestNormalizedCall(normalized, tenantId, providerName, broadcast = null) {
    logTelephonyEvent('call.received', { callId: normalized.callId, event: normalized.event, provider: providerName });

    // 1. Deduplication Check
    if (isDuplicateWebhook(normalized.callId, normalized.event, tenantId)) {
      logTelephonyEvent('call.duplicate_ignored', { callId: normalized.callId });
      return { success: true, duplicate: true };
    }

    // 2. Customer Matching
    const phoneToMatch = normalized.direction === 'outgoing' ? normalized.toNumber : normalized.fromNumber;
    let match = await this.matchCustomerByPhone(phoneToMatch, tenantId);

    // 2b. Noma'lum raqamdan KIRUVCHI qo'ng'iroq — mijoz CRM'da topilmadi.
    // Buni shunchaki "noma'lum" deb qoldirish o'rniga, avtomatik yangi
    // mijoz + sdelka ochamiz, shunda operator qo'ng'iroqni ko'rgach darhol
    // shu sdelka kartochkasida ishlay oladi (raqam allaqachon to'ldirilgan).
    if (!match && normalized.direction === 'incoming' && phoneToMatch) {
      match = await this._autoCreateLeadFromCall(phoneToMatch, tenantId).catch((e) => {
        console.error('[Telephony Service] Auto-lead yaratishda xato:', e.message);
        return null;
      });
    }

    // 3. Find Operator / Manager
    let managerId = null;

    // 3a. Eng ishonchli usul — provayder (masalan Moizvonki, supervised:1
    // bilan) qo'ng'iroqni qabul qilgan/qilgan xodimning o'z hisobini
    // (login email) to'g'ridan-to'g'ri beradi. Buni admin har bir xodim
    // uchun bir marta Sozlamalarda kiritib qo'yadi (User.moizvonkiAccount).
    if (normalized.operatorAccount) {
      const byAccount = await prisma.user.findFirst({
        where: { tenantId, moizvonkiAccount: normalized.operatorAccount }
      }).catch(() => null);
      if (byAccount) managerId = byAccount.id;
    }

    // 3a-2. TOZA usul — admin har operatorga biriktirgan SIP kanal (extension).
    // Qo'ng'iroq qaysi extension'ga tushgan bo'lsa (toNumber), aynan shu
    // extension'li operatorga biriktiriladi — chalkashish bo'lmaydi.
    if (!managerId && normalized.toNumber) {
      const byExt = await prisma.user.findFirst({
        where: { tenantId, sipExtension: String(normalized.toNumber) }
      }).catch(() => null);
      if (byExt) managerId = byExt.id;
    }

    // (OLIB TASHLANDI) Eski taxminiy fallback: toNumber = User.id yoki
    // User.name ichida qidirish — extension "7" 7-id xodimga, "Ali" ismli
    // xodimga noto'g'ri biriktirardi. Endi faqat moizvonkiAccount /
    // sipExtension bo'yicha; topilmasa — biriktirilmaydi (admin keyin belgilaydi).

    // 4. Upsert Call Log Record
    let callLog;
    if (normalized.callId) {
      callLog = await prisma.callLog.upsert({
        where: { tenantId_callId: { tenantId, callId: String(normalized.callId) } },
        update: {
          type: normalized.direction,
          status: normalized.status,
          duration: normalized.duration,
          recordingUrl: normalized.recordingUrl || undefined,
          notes: normalized.notes || undefined,
          endedAt: normalized.endedAt || new Date()
        },
        create: {
          tenantId,
          callId: String(normalized.callId),
          provider: providerName,
          type: normalized.direction,
          fromNumber: normalized.fromNumber,
          toNumber: normalized.toNumber,
          clientName: match ? match.name : (normalized.direction === 'incoming' ? 'Kiruvchi (Noma\'lum)' : 'Chiquvchi'),
          duration: normalized.duration,
          status: normalized.status,
          recordingUrl: normalized.recordingUrl,
          notes: normalized.notes,
          sipExtension: normalized.toNumber,
          managerId,
          clientId: match ? match.id : null,
          dealId: match ? match.dealId : null,
          startedAt: normalized.startedAt || new Date()
        }
      }).catch(err => {
        console.error('[Telephony Service] Upsert Error:', err.message);
        return null;
      });
    }

    // Birinchi javob (lid taymeri): operatorning chiquvchi qo'ng'irog'i yoki
    // GAPLASHILGAN kiruvchi qo'ng'iroq. O'tkazib yuborilgani hisoblanmaydi.
    if (callLog && (callLog.dealId || callLog.clientId)) {
      const gaplashildi = normalized.direction === 'outgoing' ||
        (['answered', 'completed'].includes(String(normalized.status)) && Number(normalized.duration) > 0);
      if (gaplashildi && normalized.direction !== 'missed') {
        require('../dealSignals').markFirstResponse({ tenantId, dealId: callLog.dealId || undefined, clientId: callLog.dealId ? undefined : callLog.clientId, via: 'call' }).catch(() => {});
      }
    }

    // 5. Emit Realtime Broadcast Event
    if (broadcast && callLog) {
      broadcast({
        type: normalized.event === 'incoming' ? 'incoming_call' : 'call_updated',
        callLog,
        tenantId
      });
    }

    // 6. Kick off Selo AI analysis once the recording is available. Fire
    // and forget — this can take several seconds (audio download + Gemini
    // call) and must never delay the caller (webhook response or poll loop).
    // Xarajat nazorati: 3 muvaffaqiyatsiz urinishdan keyin qayta urinilmaydi
    // (ilgari har hodisada audio qayta yuklanib, Gemini qayta chaqirilardi).
    if (callLog && normalized.recordingUrl && !callLog.aiAnalyzedAt && (callLog.aiAttempts || 0) < 3 && telephonyAiYoqilganmi()) {
      const { analyzeCallRecording } = require('../aiCallAnalysis');
      analyzeCallRecording(callLog.id).catch((e) =>
        console.error('[Telephony] AI tahlilni ishga tushirishda xato:', e.message)
      );
    }

    logTelephonyEvent(`call.${normalized.event}`, { callId: normalized.callId, status: normalized.status });
    return { success: true, callLog };
  }

  /**
   * Initiate Outbound Call
   */
  static async initiateOutboundCall({ phoneNumber, clientName, dealId, clientId, managerId, providerOverride, tenantId = 1 }) {
    const sozlama = await korxonaTelefoniya(tenantId);
    const adapter = TelephonyProviderFactory.getAdapter(providerOverride || sozlama.telephonyProvider, sozlama);

    logTelephonyEvent('call.initiated', { phoneNumber, managerId });

    // Customer matching if not passed
    let client = null;
    if (clientId) {
      client = await prisma.client.findFirst({ where: { id: Number(clientId), tenantId } }).catch(() => null);
    } else {
      const match = await this.matchCustomerByPhone(phoneNumber, tenantId);
      if (match && match.record) client = match.record;
    }

    // dealId'ni ham shu tenant'ga tegishli ekanini tekshiramiz — aks holda
    // operator boshqa kompaniyaning sdelka ID'sini kiritib, qo'ng'iroqni
    // begona sdelkaga bog'lab qo'yishi mumkin edi.
    let verifiedDealId = null;
    if (dealId) {
      const deal = await prisma.deal.findFirst({ where: { id: Number(dealId), tenantId } }).catch(() => null);
      if (deal) verifiedDealId = deal.id;
    }

    // Operatorning ichki raqami — korxona sozlamasidan olinadi.
    // Ilgari '101' qattiq yozilgan edi; boshqa raqamli ATS'da qo'ng'iroq
    // umuman ketmasdi.
    const ichkiRaqam = String(sozlama.telephonyExtension || '101');

    // Provider trigger
    const providerResult = await adapter.initiateCall({
      fromExtension: ichkiRaqam,
      toNumber: phoneNumber,
      managerId
    });

    // ATS qo'ng'iroqni boshlay olmadi — jurnalga "boshlandi" deb yozmaymiz.
    // Ilgari xato e'tiborsiz qolar, operator "Qo'ng'iroq boshlandi" degan
    // xabarni ko'rar, aslida hech narsa bo'lmagan bo'lardi.
    if (providerResult && providerResult.success === false) {
      const xato = new Error(providerResult.xato || "ATS qo'ng'iroqni boshlay olmadi");
      xato.telephony = true;
      throw xato;
    }

    const callLog = await prisma.callLog.create({
      data: {
        tenantId,
        callId: providerResult.callId || `outbound_${Date.now()}`,
        provider: adapter.name,
        type: 'outgoing',
        fromNumber: ichkiRaqam,
        toNumber: phoneNumber,
        clientName: clientName || client?.name || 'Noma\'lum mijoz',
        duration: 0,
        status: 'dialing',
        notes: 'Terilmoqda...',
        sipExtension: ichkiRaqam,
        managerId: managerId || null,
        clientId: client ? client.id : null,
        dealId: verifiedDealId,
        startedAt: new Date()
      }
    });
    // Operator qo'ng'iroq qildi — lid taymeri to'xtaydi (birinchi javob)
    require('../dealSignals').markFirstResponse({ tenantId, dealId: verifiedDealId || undefined, clientId: client ? client.id : undefined, via: 'call' }).catch(() => {});

    return { success: true, callLog, providerResult };
  }
}

TelephonyService.korxonaTelefoniya = korxonaTelefoniya;
module.exports = TelephonyService;
