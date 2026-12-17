const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { protect, requireRole, requirePermission, requireSection } = require('../middleware/auth')
const telephonyConfig = require('../services/telephony/config');
const { rateLimiter } = require('../middleware/security');

// ── TARIF: "Telefoniya AI tahlili" ────────────────────────────────
// Narxlar jadvalida bu Premium imkoniyati (Boshlang'ich va Standart
// uchun "—"). edition.js'da `telephonyAi` moduli e'lon qilingan edi,
// lekin butun kod bazasida bir marta ham tekshirilmagan: telefoniya
// yoqilgan har qanday tarifda GEMINI_API_KEY topilsa, tahlil o'z-o'zidan
// ishlab ketaverardi. Demo'da edition.js yo'q — u yerda hamma narsa ochiq.
let _edition;
try { _edition = require('../config/edition'); }
catch (e) { _edition = { hasModule: () => true }; }
const telephonyAiYoqilganmi = () => _edition.hasModule('telephonyAi');
const { sendServerError } = require('../utils/response');

// SECURITY: bu marshrut router.use(protect) dan OLDIN turishi shart —
// haqiqiy VoIP provayder (Moizvonki va h.k.) hech qachon login sessiyasi
// yoki JWT bilan so'rov yubormaydi. Avvalgi joylashuvida (protect'dan keyin)
// bu webhook har doim 401 bilan rad etilardi, ya'ni real qo'ng'iroqlar
// hech qachon CRM'ga yozilmasdi.
// :token — shu tashkilotning Tenant.webhookToken'i (Integratsiyalar
// sahifasida ko'rsatiladi), qaysi kompaniyaga tegishli qo'ng'iroq ekanini
// aniqlaydi.
// SECURITY: ilgari token berilmasa yoki noto'g'ri bo'lsa ham so'rov jim
// tarzda tenant 1'ga tushirilar edi (TELEPHONY_VERIFY_SIGNATURE ham
// standart holatda o'chiq) — bu shuni anglatardiki, token bilmagan har
// qanday kishi soxta qo'ng'iroq yozuvini tenant 1'ga kirita olardi. Endi
// token DB'dagi biror tashkilotnikiga (yoki eski o'rnatish uchun
// WEBHOOK_SECRET_TOKEN'ga) mos kelmasa, so'rov rad etiladi.
router.post('/webhook/:token?', rateLimiter(120, 60000), async (req, res) => {
  try {
    const TelephonyService = require('../services/telephony/telephonyService');
    let tenantId = null;
    if (req.params.token) {
      const tenant = await prisma.tenant.findUnique({ where: { webhookToken: req.params.token } }).catch(() => null);
      if (tenant) tenantId = tenant.id;
    }
    if (!tenantId) {
      const legacySecret = process.env.WEBHOOK_SECRET_TOKEN;
      if (legacySecret && req.params.token === legacySecret) tenantId = 1;
    }
    if (!tenantId) {
      return res.status(401).json({ success: false, message: 'Invalid or missing webhook token' });
    }
    const result = await TelephonyService.processWebhook(req, null, tenantId);
    // SECURITY: tashqi chaqiruvchiga bazadagi yozuv (raqamlar, transkript,
    // AI xulosasi) qaytarilmaydi — faqat holat.
    res.status(200).json({ success: !!(result ? result.success !== false : true), duplicate: !!(result && result.duplicate) });
  } catch (err) {
    console.error('[Telephony Webhook Isolated Exception]', err.message);
    if (err.message === 'Invalid Webhook Signature') {
      return res.status(401).json({ success: false, message: err.message });
    }
    // Always acknowledge provider with 200 OK so VoIP webhook delivery succeeds
    res.status(200).json({ success: true, errorHandled: true });
  }
});

router.use(protect);
// Bo'lim darajasidagi ruxsat — admin uchun cheklovsiz, restrictsiya
// qo'yilgan operator/manager uchun "Telefoniya" bo'limi yopilgan bo'lsa,
// UI'dan tashqari API orqali ham kirish bloklanadi. Router darajasida emas,
// har bir marshrutda: /heartbeat (har sahifada operator holati), /dial va
// /hangup (sdelka kartochkasidan qo'ng'iroq) bo'limdan tashqarida ham ishlaydi.
const telephonySection = requireSection('telephony');

const PROVIDER_LABELS = {
  generic: 'Generic (universal webhook)',
  mock: 'Test rejimi (demo ma\'lumotlar)',
  onlinepbx: 'OnlinePBX / Asterisk',
  asterisk: 'OnlinePBX / Asterisk',
  zadarma: 'Zadarma'
};

function getTelephonyConnectionInfo() {
  const provider = (telephonyConfig.provider || 'generic').toLowerCase();
  const isConfigured = provider === 'mock' || !!(telephonyConfig.apiKey || telephonyConfig.webhookSecret);
  return {
    provider: PROVIDER_LABELS[provider] || provider,
    status: isConfigured ? 'connected' : 'not_configured'
  };
}

// Jadval sxemasi endi Prisma migratsiyalari bilan boshqariladi (0_init) —
// so'rov ishlovchisidan DDL bajarilmaydi (ilgari modeldan farqli, eskirgan
// ustunlar bilan `CREATE TABLE IF NOT EXISTS` yurardi — audit I-26).
async function ensureCallLogsTableExists() { /* no-op */ }

// ── GET /api/telephony/logs — Qo'ng'iroqlar tarixini olish ──
router.get('/logs', telephonySection, async (req, res) => {
  try {
    await ensureCallLogsTableExists();

    const { type, status, search, page = 1, limit = 50 } = req.query;
    const where = { tenantId: req.user.tenantId };

    if (type && type !== 'all') {
      where.type = type;
    }
    if (status && status !== 'all') {
      where.status = status;
    }
    if (search) {
      const q = search.trim();
      where.OR = [
        { fromNumber: { contains: q, mode: 'insensitive' } },
        { toNumber: { contains: q, mode: 'insensitive' } },
        { clientName: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } }
      ];
    }

    const take = parseInt(limit);
    const skip = (parseInt(page) - 1) * take;

    const [logs, total] = await Promise.all([
      prisma.callLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take,
        skip,
        include: {
          manager: { select: { id: true, fullName: true, name: true, avatar: true } },
          client: { select: { id: true, name: true, phone: true, company: true } },
          deal: { select: { id: true, productName: true, amount: true, stage: { select: { name: true, color: true } } } }
        }
      }).catch(() => []),
      prisma.callLog.count({ where }).catch(() => 0)
    ]);

    res.json({ logs: logs || [], total: total || 0, page: parseInt(page), limit: take });
  } catch (err) {
    console.error('[Telephony Logs Error]', err);
    res.json({ logs: [], total: 0, page: 1, limit: 50 });
  }
});

// ── GET /api/telephony/stats — Qo'ng'iroqlar statistikasi ──
router.get('/stats', telephonySection, async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let calls = await prisma.callLog.findMany({
      where: { createdAt: { gte: today }, tenantId: req.user.tenantId }
    }).catch(() => []);

    // Agar vaqt zonasi farqi sababli today bo'sh bo'lsa, tenantning mavjud barcha qo'ng'iroqlarini olish
    if (!calls.length) {
      calls = await prisma.callLog.findMany({
        where: { tenantId: req.user.tenantId },
        take: 50,
        orderBy: { createdAt: 'desc' }
      }).catch(() => []);
    }

    const totalCalls = calls.length;
    const answeredCalls = calls.filter(c => c.status === 'answered' || (c.duration && c.duration > 0)).length;
    const missedCalls = calls.filter(c => c.status === 'missed' || !c.duration).length;
    const totalDuration = calls.reduce((sum, c) => sum + (c.duration || 0), 0);
    const avgDuration = answeredCalls > 0 ? Math.round(totalDuration / answeredCalls) : 0;

    res.json({
      totalCalls,
      answeredCalls,
      missedCalls,
      totalDuration,
      avgDuration
    });
  } catch (err) {
    console.error('[Telephony Stats Error]', err);
    res.json({ totalCalls: 0, answeredCalls: 0, missedCalls: 0, totalDuration: 0, avgDuration: 0 });
  }
});

// ── "Telefoniya tahlili" — bitta sodda joyda: necha kishi qo'ng'iroq
// qildi, nechtasi zakazga aylandi, nechta mijoz issiq/o'rtacha/sovuq.
// "Issiq/sovuq" — Selo AI qo'ng'iroqni tinglab chiqargan aiSentiment'dan
// olinadi (positive → issiq, negative → sovuq, neutral → o'rtacha),
// "zakazga aylandi" — qo'ng'iroq biriktirilgan sdelka g'olib (isWon)
// bosqichga tushganini bildiradi.
router.get('/analytics-summary', telephonySection, async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    const { days = 30 } = req.query;
    const since = new Date();
    since.setDate(since.getDate() - Number(days));

    const calls = await prisma.callLog.findMany({
      where: { tenantId: req.user.tenantId, createdAt: { gte: since } },
      select: {
        id: true, status: true, duration: true, aiSentiment: true,
        deal: { select: { stage: { select: { isWon: true } } } }
      }
    }).catch(() => []);

    const totalCalls = calls.length;
    const answeredCalls = calls.filter(c => c.status === 'answered' || (c.duration && c.duration > 0)).length;
    const missedCalls = totalCalls - answeredCalls;
    const convertedCalls = calls.filter(c => c.deal && c.deal.stage && c.deal.stage.isWon).length;

    const analyzed = calls.filter(c => !!c.aiSentiment);
    const hot = analyzed.filter(c => c.aiSentiment === 'positive').length;
    const cold = analyzed.filter(c => c.aiSentiment === 'negative').length;
    const warm = analyzed.length - hot - cold;

    const pct = (n, d) => d > 0 ? Math.round((n / d) * 100) : 0;

    res.json({
      days: Number(days),
      totalCalls, answeredCalls, missedCalls,
      convertedCalls, conversionPct: pct(convertedCalls, totalCalls),
      analyzedCalls: analyzed.length,
      hot, warm, cold,
      hotPct: pct(hot, analyzed.length), warmPct: pct(warm, analyzed.length), coldPct: pct(cold, analyzed.length)
    });
  } catch (err) {
    console.error('[Telephony Analytics Summary Error]', err);
    res.json({ totalCalls: 0, answeredCalls: 0, missedCalls: 0, convertedCalls: 0, conversionPct: 0, analyzedCalls: 0, hot: 0, warm: 0, cold: 0, hotPct: 0, warmPct: 0, coldPct: 0 });
  }
});

// ═══════════════════════════════════════════════════════════════
// SIP / IP-TELEFONIYA ULASH
// Har bir korxona o'z ATS'ini interfeys orqali ulaydi. Sozlamalar
// CompanySettings da saqlanadi — server env'iga tegilmaydi, qayta
// ishga tushirish shart emas.
// ═══════════════════════════════════════════════════════════════
const sipProviders = require('../services/telephony/providers');

// Mavjud provayderlar ro'yxati va har biri qanday maydonlar so'rashi
router.get('/sip-providers', requireRole('admin'), (req, res) => {
  res.json({ providers: sipProviders.royxat() });
});

// Joriy sozlama (maxfiy kalitlar QAYTARILMAYDI — faqat to'ldirilgani belgisi)
router.get('/sip-config', requireRole('admin'), async (req, res, next) => {
  try {
    const cs = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    const s = cs || {};
    const p = sipProviders.provayder(s.telephonyProvider);
    const holat = sipProviders.tekshir(s.telephonyProvider, s);
    // Sirlarni ochib bermaymiz: faqat "to'ldirilgan / bo'sh" holati.
    const qiymatlar = {};
    for (const m of p.maydonlar) {
      const v = s[m.key];
      qiymatlar[m.key] = m.sir ? (v ? '••••••••' : '') : (v || '');
    }
    res.json({
      provider: s.telephonyProvider || null,
      providerNomi: s.telephonyProvider ? p.nom : null,
      qiymatlar,
      toliq: !!s.telephonyProvider && holat.toliq,
      yetishmayotgan: holat.yetishmayotgan
    });
  } catch (e) { next(e); }
});

// Sozlamani saqlash
router.patch('/sip-config', requireRole('admin'), async (req, res, next) => {
  try {
    const { provider } = req.body;
    if (!provider) return res.status(400).json({ message: 'Provayder tanlanmagan' });
    const p = sipProviders.provayder(provider);
    if (p.key !== String(provider).toLowerCase()) {
      return res.status(400).json({ message: "Bunday provayder ro'yxatda yo'q" });
    }

    const data = { telephonyProvider: p.key };
    // Faqat SHU provayderga tegishli maydonlar saqlanadi — so'rovga
    // qo'shilgan begona maydon bazaga tushmaydi.
    for (const m of p.maydonlar) {
      const v = req.body[m.key];
      if (v === undefined) continue;
      // Maskalangan qiymat qaytib kelsa — eski kalitni saqlab qolamiz.
      if (m.sir && String(v).startsWith('••')) continue;
      data[m.key] = String(v).trim() || null;
    }

    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } });

    const yangi = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    const holat = sipProviders.tekshir(p.key, yangi || {});
    res.json({
      message: p.nom + ' sozlamalari saqlandi',
      toliq: holat.toliq,
      yetishmayotgan: holat.yetishmayotgan
    });
  } catch (e) { next(e); }
});

// Ulanishni tekshirish — ATS'ga haqiqiy so'rov yuboradi
router.post('/sip-test', requireRole('admin'), async (req, res) => {
  try {
    const TelephonyService = require('../services/telephony/telephonyService');
    const sozlama = await TelephonyService.korxonaTelefoniya(req.user.tenantId);
    if (!sozlama.telephonyProvider) {
      return res.status(400).json({ ok: false, xabar: 'Avval provayder tanlang va saqlang' });
    }
    const holat = sipProviders.tekshir(sozlama.telephonyProvider, sozlama);
    if (!holat.toliq) {
      return res.status(400).json({ ok: false, xabar: "To'ldirilmagan maydonlar: " + holat.yetishmayotgan.join(', ') });
    }
    const Factory = require('../services/telephony/providerFactory');
    const adapter = Factory.getAdapter(sozlama.telephonyProvider, sozlama);
    if (typeof adapter.testUlanish !== 'function') {
      return res.json({ ok: true, xabar: 'Bu provayder uchun avtomatik tekshiruv yo\'q — webhook orqali ishlaydi' });
    }
    const natija = await adapter.testUlanish();
    res.status(natija.ok ? 200 : 400).json(natija);
  } catch (e) {
    res.status(400).json({ ok: false, xabar: 'Tekshiruvda xato: ' + e.message.slice(0, 140) });
  }
});

// Sozlamani o'chirish (ATS'ni uzish)
router.delete('/sip-config', requireRole('admin'), async (req, res, next) => {
  try {
    const mavjud = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    if (mavjud) {
      await prisma.companySettings.update({
        where: { id: mavjud.id },
        data: { telephonyProvider: null, telephonyDomain: null, telephonyApiKey: null,
                telephonyApiSecret: null, telephonyExtension: null, telephonyCallUrl: null }
      });
    }
    res.json({ message: 'ATS uzildi' });
  } catch (e) { next(e); }
});

// ── POST /api/telephony/dial — Softphone terish ──
// ══════════════════════════════════════════════════════════════════
// OPERATOR KANALLARI — har operatorga SIP extension (kanal) biriktirish
// Qo'ng'iroq shu extension'ga tushsa, aynan shu operatorga biriktiriladi
// (processWebhook 3a-2 orqali) — 10 operator chalkashmaydi.
// ══════════════════════════════════════════════════════════════════
router.get('/operator-extensions', requireRole('admin'), async (req, res, next) => {
  try {
    const operators = await prisma.user.findMany({
      where: { tenantId: req.user.tenantId, isActive: true, role: { in: ['operator', 'manager', 'admin'] } },
      select: { id: true, fullName: true, name: true, email: true, role: true, sipExtension: true },
      orderBy: { id: 'asc' }
    });
    res.json({ operators });
  } catch (e) { next(e); }
});

router.patch('/operator-extensions', requireRole('admin'), async (req, res, next) => {
  try {
    const map = (req.body && req.body.extensions) || {};
    const tenantId = req.user.tenantId;
    const ids = Object.keys(map).map(Number).filter(n => Number.isInteger(n) && n > 0);
    let updated = 0;
    for (const id of ids) {
      const raw = map[id];
      const ext = (raw === '' || raw == null) ? null : String(raw).trim().slice(0, 20);
      const r = await prisma.user.updateMany({ where: { id, tenantId }, data: { sipExtension: ext } });
      updated += r.count;
    }
    res.json({ message: updated + ' ta operator kanali saqlandi', updated });
  } catch (e) { next(e); }
});

router.post('/dial', requirePermission('telephony.dial'), async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    const { phoneNumber, clientName, dealId, clientId } = req.body;
    if (!phoneNumber) {
      return res.status(400).json({ message: 'Raqam kiritilishi shart' });
    }

    const TelephonyService = require('../services/telephony/telephonyService');
    const result = await TelephonyService.initiateOutboundCall({
      phoneNumber,
      clientName,
      dealId,
      clientId,
      managerId: req.userId || null,
      tenantId: req.user.tenantId
    });

    const broadcast = req.app.get('broadcast');
    if (broadcast && result.callLog) {
      broadcast({ type: 'call_started', callLog: result.callLog, tenantId: req.user.tenantId });
    }

    res.json({ success: true, message: 'Qo\'ng\'iroq boshlandi', callLog: result.callLog });
  } catch (err) {
    // ATS bilan bog'liq xato — foydalanuvchiga aynan sababini ko'rsatamiz
    // (sozlama to'liq emas, ATS javob bermadi va h.k.), 500 emas.
    if (err && err.telephony) {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error('[Telephony Dial Error]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/telephony/hangup — Qo'ng'iroqni yakunlash ──
router.post('/hangup', async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    // SECURITY: recordingUrl brauzerdan QABUL QILINMAYDI — yozuv faqat ATS
    // webhook'idan keladi. (Ilgari istalgan foydalanuvchi har qanday
    // qo'ng'iroqqa ixtiyoriy URL yozib, server tomonidan yuklatardi — SSRF.)
    const { callId, duration, notes } = req.body;
    if (!callId) {
      return res.status(400).json({ message: 'Call ID shart' });
    }

    // TO'G'RILIK: bu yerda ilgari real duration/recordingUrl berilmasa,
    // tasodifiy son (15-105 soniya) va tasodifiy SoundHelix musiqa fayli
    // "yozuv" sifatida yozib qo'yilardi — go'yo haqiqiy qo'ng'iroq shunday
    // davom etgan va yozib olingandek. Bu operator statistikasi va AI
    // tahlilini butunlay soxtalashtirardi. Endi real bo'lmasa — 0 / null.
    const dur = Math.max(0, Math.min(86400, parseInt(duration, 10) || 0));

    let updated = null;
    try {
      const existingCall = await prisma.callLog.findFirst({ where: { id: Number(callId), tenantId: req.user.tenantId } });
      // Faqat o'z qo'ng'irog'i (yoki admin) — boshqa operatornikini yozib bo'lmaydi
      if (!existingCall || (req.user.role !== 'admin' && existingCall.managerId && existingCall.managerId !== req.userId)) {
        return res.status(404).json({ message: "Qo'ng'iroq topilmadi" });
      }
      updated = await prisma.callLog.update({
        where: { id: existingCall.id },
        data: {
          duration: dur,
          // Suhbat bo'lmagan (0 soniya) qo'ng'iroq "javob berildi" emas
          status: dur > 0 ? 'answered' : 'completed',
          endedAt: new Date(),
          notes: (typeof notes === 'string' && notes.trim()) ? notes.trim().slice(0, 2000) : (dur > 0 ? 'Suhbat yakunlandi' : 'Yakunlandi (suhbatsiz)')
        }
      });
    } catch(e) {
      return sendServerError(res, e);
    }

    const broadcast = req.app.get('broadcast');
    if (broadcast) {
      broadcast({ type: 'call_ended', callLog: updated, tenantId: req.user.tenantId });
    }

    res.json({ success: true, message: 'Qo\'ng\'iroq yakunlandi', callLog: updated });
  } catch (err) {
    console.error('[Telephony Hangup Error]', err);
    sendServerError(res, err);
  }
});

// In-memory Operator Presence & Working Hours Tracker (amoCRM / Bitrix24 style)
const userPresenceStore = {};

function getOrCreatePresence(userId, name) {
  if (!userPresenceStore[userId]) {
    const now = new Date();
    userPresenceStore[userId] = {
      userId,
      name: name || 'Operator',
      shiftStartAt: now,
      lastActiveAt: now,
      onlineSecondsToday: 0, // Real 0 seconds at shift start
      idleSecondsToday: 0,
      isIdle: false
    };
  }
  return userPresenceStore[userId];
}

/**
 * POST /api/telephony/heartbeat — Smart Heartbeat with 10-min Idle Detector
 */
router.post('/heartbeat', async (req, res) => {
  try {
    const userId = req.userId || (req.user ? req.user.id : null);
    if (!userId) return res.json({ success: false });

    const { isIdle } = req.body;
    const presence = getOrCreatePresence(userId, req.user ? (req.user.fullName || req.user.name) : 'Operator');

    const now = new Date();
    const elapsedSeconds = Math.round((now.getTime() - presence.lastActiveAt.getTime()) / 1000);
    const step = Math.min(Math.max(elapsedSeconds, 1), 60);

    presence.lastActiveAt = now; // Always update last active timestamp on heartbeat!

    if (isIdle) {
      presence.isIdle = true;
      presence.idleSecondsToday += step;
    } else {
      presence.isIdle = false;
      presence.onlineSecondsToday += step;
    }

    res.json({
      success: true,
      onlineSecondsToday: presence.onlineSecondsToday,
      idleSecondsToday: presence.idleSecondsToday,
      isIdle: presence.isIdle,
      shiftStartAt: presence.shiftStartAt
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

// ── GET /api/telephony/sip-status — SIP liniyalar va operatorlar holati ──
router.get('/sip-status', telephonySection, async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [managers, todayLogs] = await Promise.all([
      prisma.user.findMany({
        where: { tenantId: req.user.tenantId },
        select: { id: true, fullName: true, name: true, role: true, avatar: true, isActive: true }
      }).catch(() => []),
      prisma.callLog.findMany({
        where: { createdAt: { gte: today }, tenantId: req.user.tenantId }
      }).catch(() => [])
    ]);

    const now = new Date();
    const sipLines = managers.map((m, index) => {
      const ext = (101 + index).toString();
      const mLogs = (todayLogs || []).filter(l => l.managerId === m.id || l.sipExtension === ext || l.toNumber === ext);
      const totalCalls = mLogs.length;
      const totalDuration = mLogs.reduce((s, l) => s + (l.duration || 0), 0);
      const answered = mLogs.filter(l => l.status === 'answered' || l.duration > 0).length;

      const p = userPresenceStore[m.id];
      let status = 'offline';
      let currentCall = null;
      let onlineSec = 0;
      let idleSec = 0;
      let shiftStart = null;
      let lastActiveAt = null;

      if (p) {
        onlineSec = p.onlineSecondsToday;
        idleSec = p.idleSecondsToday;
        shiftStart = p.shiftStartAt;
        lastActiveAt = p.lastActiveAt;

        const idleTimeMs = now.getTime() - p.lastActiveAt.getTime();
        if (p.isIdle || idleTimeMs >= 10 * 60 * 1000) {
          status = 'idle';
        } else if (idleTimeMs >= 5 * 60 * 1000) { // Active in last 5 minutes = online!
          status = 'idle';
        } else {
          status = 'online';
        }
      }

      return {
        ext,
        managerId: m.id,
        managerName: m.fullName || m.name || 'Manager',
        role: m.role,
        avatar: m.avatar,
        status,
        lastActiveAt,
        totalCalls,
        answered,
        totalDuration,
        currentCall,
        onlineSec,
        idleSec,
        shiftStart
      };
    });

    res.json({ sipLines, ...getTelephonyConnectionInfo() });
  } catch (err) {
    console.error('[Telephony SIP Status Error]', err);
    res.json({ sipLines: [], ...getTelephonyConnectionInfo() });
  }
});

// ── GET /api/telephony/operator-analytics — Operatorlar Tahlili va Grafiklar ──
router.get('/operator-analytics', telephonySection, async (req, res) => {
  try {
    await ensureCallLogsTableExists();
    const { period = 'all' } = req.query;

    let startDate = null;
    const now = new Date();
    if (period === 'today') {
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (period === 'week') {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (period === 'month') {
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    const where = startDate
      ? { createdAt: { gte: startDate }, tenantId: req.user.tenantId }
      : { tenantId: req.user.tenantId };

    const [managers, allLogs] = await Promise.all([
      prisma.user.findMany({
        where: { tenantId: req.user.tenantId },
        select: { id: true, fullName: true, name: true, role: true, avatar: true, isActive: true }
      }).catch(() => []),
      prisma.callLog.findMany({
        where,
        orderBy: { createdAt: 'desc' }
      }).catch(() => [])
    ]);

    // SECURITY/ACCURACY: qo'ng'iroqlar operatorlarga ilgari "101 + ro'yxatdagi
    // tartib raqami" kabi o'ylab topilgan (haqiqiy bo'lmagan) ichki liniya
    // bo'yicha ham moslashtirilar edi — bu tasodifiy mos kelish orqali
    // qo'ng'iroqni noto'g'ri operatorga yozib qo'yishi (yoki umuman
    // topilmasligi) mumkin edi. Har bir qo'ng'iroqning managerId'si allaqachon
    // qabul qilinish vaqtida ishonchli manba (moizvonkiAccount) orqali
    // aniqlangan (telephonyService.js), shuning uchun endi faqat shu haqiqiy
    // bog'lanishga tayaniladi. Liniya raqami esa operatorning o'z
    // qo'ng'iroqlaridagi haqiqiy sipExtension qiymatidan olinadi.
    const operatorStats = managers.map((m) => {
      const mLogs = allLogs.filter(l => l.managerId === m.id);
      const extCounts = {};
      mLogs.forEach(l => { if (l.sipExtension) extCounts[l.sipExtension] = (extCounts[l.sipExtension] || 0) + 1; });
      const ext = Object.keys(extCounts).sort((a, b) => extCounts[b] - extCounts[a])[0] || '—';
      const totalCalls = mLogs.length;
      const answeredCalls = mLogs.filter(l => l.status === 'answered' || l.duration > 0).length;
      const missedCalls = mLogs.filter(l => l.status === 'missed' || l.duration === 0).length;
      const totalTalkTime = mLogs.reduce((s, l) => s + (l.duration || 0), 0);
      const avgTalkTime = answeredCalls > 0 ? Math.round(totalTalkTime / answeredCalls) : 0;
      const efficiencyRate = totalCalls > 0 ? Math.round((answeredCalls / totalCalls) * 100) : 0;

      let badge = '⚡ Operator';
      if (efficiencyRate >= 90 && totalCalls > 0) badge = '⭐ Top Performer';
      else if (totalTalkTime > 300) badge = '🔥 Aktiv Talker';

      // Selo AI qo'ng'iroq tahlili — shu menejerning qo'ng'iroqlari kesimida
      const analyzedLogs = mLogs.filter(l => l.aiAnalyzedAt);
      const aiPositive = analyzedLogs.filter(l => l.aiSentiment === 'positive').length;
      const aiNegative = analyzedLogs.filter(l => l.aiSentiment === 'negative').length;
      const aiNeutral = analyzedLogs.length - aiPositive - aiNegative;
      const scoredLogs = analyzedLogs.filter(l => Number.isFinite(l.aiScore));
      const aiAvgScore = scoredLogs.length > 0
        ? Math.round((scoredLogs.reduce((s, l) => s + l.aiScore, 0) / scoredLogs.length) * 10) / 10
        : null;

      const p = userPresenceStore[m.id];
      let status = 'offline';
      let currentCall = null;
      let onlineSec = 0;
      let idleSec = 0;
      let shiftStart = null;

      if (p) {
        onlineSec = p.onlineSecondsToday;
        idleSec = p.idleSecondsToday;
        shiftStart = p.shiftStartAt;

        const idleTimeMs = now.getTime() - p.lastActiveAt.getTime();
        if (p.isIdle || idleTimeMs >= 10 * 60 * 1000) {
          status = 'idle';
        } else if (idleTimeMs >= 30 * 60 * 1000) {
          status = 'offline';
        } else {
          status = 'online';
        }
      }

      const totalTime = onlineSec + idleSec;
      const activeWorkRatio = totalTime > 0 ? Math.round((onlineSec / totalTime) * 100) : 0;

      return {
        managerId: m.id,
        name: m.fullName || m.name || 'Manager',
        ext,
        role: m.role,
        avatar: m.avatar,
        status,
        currentCall,
        totalCalls,
        answeredCalls,
        missedCalls,
        totalTalkTime,
        avgTalkTime,
        efficiencyRate,
        onlineSec,
        idleSec,
        shiftStart,
        activeWorkRatio,
        badge,
        aiAnalyzedCount: analyzedLogs.length,
        aiPositive,
        aiNeutral,
        aiNegative,
        aiAvgScore
      };
    });

    // Sort by total calls descending
    operatorStats.sort((a, b) => b.totalCalls - a.totalCalls);

    // Top Performers
    const topTalker = [...operatorStats].sort((a, b) => b.totalTalkTime - a.totalTalkTime)[0] || null;
    const topAnswered = [...operatorStats].sort((a, b) => b.answeredCalls - a.answeredCalls)[0] || null;
    const topOnline = [...operatorStats].sort((a, b) => b.onlineSec - a.onlineSec)[0] || null;

    // So'nggi Selo AI tahlillari — boshliq bitta joydan mijozlar fikri va
    // operatorlar kamchiliklarini ko'rishi uchun (jadval bandi 7).
    const recentAnalyses = allLogs
      .filter(l => l.aiAnalyzedAt && l.aiSummary)
      .slice(0, 20)
      .map(l => {
        const mgr = managers.find(m => m.id === l.managerId);
        return {
          id: l.id,
          managerName: mgr ? (mgr.fullName || mgr.name) : null,
          clientName: l.clientName,
          fromNumber: l.fromNumber,
          toNumber: l.toNumber,
          dealId: l.dealId,
          sentiment: l.aiSentiment,
          summary: l.aiSummary,
          analyzedAt: l.aiAnalyzedAt,
          aiScore: l.aiScore,
          aiCustomerSummary: l.aiCustomerSummary,
          aiOperatorSummary: l.aiOperatorSummary,
          aiRecommendations: l.aiRecommendations,
          recordingUrl: l.recordingUrl,
          createdAt: l.createdAt
        };
      });

    res.json({
      period,
      operators: operatorStats,
      topPerformers: {
        topTalker,
        topAnswered,
        topOnline
      },
      recentAnalyses
    });
  } catch (err) {
    console.error('[Telephony Analytics Error]', err);
    sendServerError(res, err);
  }
});

// So'zlarni sanashda e'tiborga olinmaydigan umumiy (ma'nosiz) so'zlar —
// o'zbek va rus tillarida eng ko'p uchraydigan bog'lovchi/yordamchi so'zlar.
// Bu ro'yxat tufayli "muammo so'zlari" chiqishi mumkin bo'lgan haqiqiy
// shikoyat mavzularini ("narx", "kechikish", "sifat" kabi) ko'rsatadi.
const STOPWORDS = new Set([
  'va','bilan','uchun','ham','lekin','yoki','emas','bu','shu','u','men','siz','biz','ular',
  'edi','ekan','deb','degan','qildi','qilib','qilgan','bo\'ldi','bo\'lib','bo\'lgan','bor','yo\'q',
  'juda','faqat','keyin','oldin','hozir','endi','yana','esa','ki','ya\'ni','ustida','haqida',
  'mijoz','operator','sotuvchi','aytdi','so\'radi','javob','berdi','gapirdi','qo\'ng\'iroq','suhbat',
  'и','в','на','с','по','что','это','не','да','нет','как','но','а','из','к','у','о','же','был','была',
  'клиент','оператор','сказал','спросил','ответил','звонок','разговор','для','его','ее','их','мы','вы','он','она'
]);

function extractTopKeywords(texts, limit = 12) {
  const freq = {};
  for (const text of texts) {
    if (!text) continue;
    const words = text.toLowerCase().match(/[a-zA-Zа-яёʻʼ']{4,}/g) || [];
    for (const w of words) {
      if (STOPWORDS.has(w)) continue;
      freq[w] = (freq[w] || 0) + 1;
    }
  }
  return Object.entries(freq)
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word, count]) => ({ word, count }));
}

// ── GET /api/telephony/sentiment-stats — "Mijozlar nima deyapti" statistikasi ──
// Arzon yechim: yangi AI so'rov yubormaydi, faqat allaqachon tahlil qilingan
// qo'ng'iroqlardagi aiSentiment/aiSummary'ni jamlaydi (bepul agregatsiya).
router.get('/sentiment-stats', telephonySection, async (req, res) => {
  try {
    const { days = 30 } = req.query;
    const since = new Date();
    since.setDate(since.getDate() - Number(days));

    const analyzed = await prisma.callLog.findMany({
      where: {
        tenantId: req.user.tenantId,
        aiAnalyzedAt: { gte: since, not: null }
      },
      select: {
        id: true, clientName: true, dealId: true, managerId: true,
        aiSentiment: true, aiSummary: true, aiAnalyzedAt: true
      },
      orderBy: { aiAnalyzedAt: 'desc' }
    }).catch(() => []);

    const positive = analyzed.filter(c => c.aiSentiment === 'positive').length;
    const negative = analyzed.filter(c => c.aiSentiment === 'negative').length;
    const neutral = analyzed.length - positive - negative;
    const total = analyzed.length;
    const pct = (n) => total > 0 ? Math.round((n / total) * 100) : 0;

    // Kunlik trend
    const dailyMap = {};
    analyzed.forEach(c => {
      const d = c.aiAnalyzedAt.toISOString().split('T')[0];
      if (!dailyMap[d]) dailyMap[d] = { date: d, positive: 0, neutral: 0, negative: 0 };
      dailyMap[d][c.aiSentiment === 'positive' || c.aiSentiment === 'negative' ? c.aiSentiment : 'neutral']++;
    });
    const dailyTrend = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));

    // Salbiy suhbatlardan asosiy shikoyat mavzularini ajratib olamiz (bepul,
    // AI chaqirmasdan — lokal so'z chastotasi tahlili).
    const negativeCalls = analyzed.filter(c => c.aiSentiment === 'negative');
    const topComplaintKeywords = extractTopKeywords(negativeCalls.map(c => c.aiSummary));

    res.json({
      total,
      positive, neutral, negative,
      positivePct: pct(positive), neutralPct: pct(neutral), negativePct: pct(negative),
      dailyTrend,
      topComplaintKeywords,
      recentNegative: negativeCalls.slice(0, 15).map(c => ({
        id: c.id, clientName: c.clientName, dealId: c.dealId,
        summary: c.aiSummary, analyzedAt: c.aiAnalyzedAt
      }))
    });
  } catch (err) {
    console.error('[Telephony Sentiment Stats Error]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/telephony/calls/:id/analyze — Selo AI orqali qayta tahlil qilish ──
router.post('/calls/:id/analyze', telephonySection, requireRole('admin', 'manager'), async (req, res) => {
  try {
    // Qo'lda qayta tahlil ham xuddi shu tarif cheklovi ostida — aks holda
    // avtomatik ishga tushishi yopilgan tarifda ham shu tugma orqali
    // Premium imkoniyatidan foydalanish mumkin bo'lardi.
    if (!telephonyAiYoqilganmi()) {
      return res.status(404).json({ message: "Telefoniya AI tahlili bu tarifga kirmaydi" });
    }
    const { analyzeCallRecording } = require('../services/aiCallAnalysis');
    const callLog = await prisma.callLog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!callLog) return res.status(404).json({ message: 'Qo\'ng\'iroq topilmadi' });

    const updated = await analyzeCallRecording(callLog.id);
    if (!updated) return res.status(422).json({ message: "AI tahlil qila olmadi: Gemini kaliti sozlanmagan, yozuv mavjud emas yoki yuklab bo'lmadi" });
    res.json(updated);
  } catch (err) {
    sendServerError(res, err);
  }
});

// ── POST /api/telephony/calls/:id/review — operator "ko'rdim" deb tasdiqlaydi ──
router.post('/calls/:id/review', telephonySection, async (req, res) => {
  try {
    const existing = await prisma.callLog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Qo\'ng\'iroq topilmadi' });
    const updated = await prisma.callLog.update({
      where: { id: existing.id },
      data: { aiReviewedAt: new Date() }
    });
    res.json(updated);
  } catch (err) {
    if (err.code === 'P2025') return res.status(404).json({ message: 'Qo\'ng\'iroq topilmadi' });
    sendServerError(res, err);
  }
});

// ── DELETE /api/telephony/calls/:id — qo'ng'iroq yozuvini o'chirish ──
router.delete('/calls/:id', telephonySection, requirePermission('telephony.delete'), async (req, res) => {
  try {
    const existing = await prisma.callLog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Qo\'ng\'iroq topilmadi' });
    await prisma.callLog.delete({ where: { id: existing.id } });
    res.json({ message: 'Qo\'ng\'iroq yozuvi o\'chirildi' });
  } catch (err) {
    sendServerError(res, err);
  }
});

module.exports = router;
