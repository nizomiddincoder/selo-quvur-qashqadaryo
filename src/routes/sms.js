/**
 * /api/sms — SMS RASSILKA (Eskiz.uz)
 * ═══════════════════════════════════════════════════════════════
 * server.js'da requireModule('sms') ortida ulangan: tarifda modul yo'q
 * bo'lsa hamma marshrut 404.
 *
 * Ruxsatlar:
 *   • sozlamalar va test SMS — faqat admin (Eskiz login/paroli);
 *   • bitta SMS — 'sms.send';
 *   • ommaviy rassilka (preview, yaratish, yuborish, bekor qilish) — 'sms.campaign';
 *   • mijozni rassilkadan chiqarish — 'clients.edit' (mijoz kartasidan ham chaqiriladi);
 *   • callback — autentifikatsiyasiz (Eskiz chaqiradi), tenant URL tokenidan.
 *
 * Eskiz paroli va tokeni HECH QACHON javobda qaytarilmaydi.
 */
const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole, requireSection, requirePermission, hasPermission } = require('../middleware/auth');
const { rateLimiter } = require('../middleware/security');
const { hasModule } = require('../config/edition');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');
const eskiz = require('../services/eskiz');
const sms = require('../services/smsCampaign');

const router = express.Router();

// Fon jarayoni (rassilka) uchun broadcast funksiyasini birinchi so'rovdan olamiz
router.use((req, res, next) => {
  sms.setBroadcaster(req.app && req.app.get('broadcast'));
  next();
});

// ── CALLBACK (Eskiz → biz) — protect'dan OLDIN: Eskiz sessiya/JWT yubormaydi ──
// Har doim darhol 200: Eskiz qayta-qayta urinmasin va tokenning to'g'ri-noto'g'riligi
// javobdan bilinmasin. Tenant faqat URL'dagi webhookToken'dan aniqlanadi.
router.post('/callback/:token', rateLimiter(600, 60000), (req, res) => {
  res.status(200).json({ ok: true });
  const token = String(req.params.token || '');
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!token || token.length > 100) return;
  (async () => {
    const tenant = await prisma.tenant.findUnique({ where: { webhookToken: token }, select: { id: true } });
    if (!tenant) return;
    await sms.applyDeliveryReport(tenant.id, body);
  })().catch(e => console.warn('[SMS callback] qayta ishlanmadi:', e.message));
});

router.use(protect);

// ── Yordamchilar ────────────────────────────────────────────────

const isAdmin = (req) => req.user && req.user.role === 'admin';

function parseId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

function sendEskizError(res, e) {
  if (e instanceof eskiz.EskizError) {
    const status = ['not_configured', 'invalid_phone'].includes(e.code) ? 400 : 502;
    return res.status(status).json({ message: e.message, code: e.code });
  }
  throw e;
}

const CAMPAIGN_SELECT = {
  id: true, name: true, text: true, filter: true, status: true, total: true, sent: true,
  delivered: true, failed: true, createdById: true, startedAt: true, finishedAt: true, createdAt: true
};

function campaignOut(c) {
  if (!c) return c;
  let filter = {};
  try { filter = c.filter ? JSON.parse(c.filter) : {}; } catch (_) { filter = {}; }
  return { ...c, filter, segments: sms.smsSegments(c.text).segments };
}

// ── OPT-OUT (mijoz kartasidan ham) ─────────────────────────────
// POST /api/sms/opt-out { clientId, optOut }
router.post('/opt-out', requirePermission('clients.edit'), async (req, res, next) => {
  try {
    const { clientId, optOut } = req.body || {};
    const id = parseId(clientId);
    if (!id) return res.status(400).json({ message: "clientId noto'g'ri" });
    if (typeof optOut !== 'boolean') return res.status(400).json({ message: "optOut true yoki false bo'lishi kerak" });
    const r = await prisma.client.updateMany({ where: { id, tenantId: req.user.tenantId }, data: { smsOptOut: optOut } });
    if (!r.count) return res.status(404).json({ message: 'Mijoz topilmadi' });
    res.json({ ok: true, clientId: id, smsOptOut: optOut });
  } catch (e) { next(e); }
});

// Qolgan hamma narsa — SMS bo'limiga kirish huquqi bilan
router.use(requireSection('sms'));

// GET /api/sms/meta — forma uchun: manbalar, shaharlar, foydalanuvchi huquqlari
router.get('/meta', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const [sources, cities, settings] = await Promise.all([
      prisma.deal.findMany({ where: { tenantId }, distinct: ['source'], select: { source: true }, take: 100 }),
      prisma.client.groupBy({
        by: ['city'], where: { tenantId, city: { not: null } }, _count: { _all: true },
        orderBy: { _count: { city: 'desc' } }, take: 300
      }),
      prisma.companySettings.findFirst({ where: { tenantId }, select: { eskizEmail: true, eskizPassword: true } })
    ]);
    res.json({
      sources: sources.map(s => s.source).filter(Boolean).sort(),
      cities: cities.map(c => (c.city || '').trim()).filter(Boolean),
      configured: !!(settings && settings.eskizEmail && settings.eskizPassword),
      maxTextLength: sms.MAX_TEXT_LENGTH,
      maxRecipients: sms.MAX_RECIPIENTS,
      can: {
        admin: isAdmin(req),
        send: hasPermission(req.user, 'sms.send'),
        campaign: hasPermission(req.user, 'sms.campaign')
      }
    });
  } catch (e) { next(e); }
});

// ═══════════════════════ SOZLAMALAR (admin) ═══════════════════════

// GET /api/sms/settings[?balance=1]
router.get('/settings', requireRole('admin'), async (req, res, next) => {
  try {
    const s = await prisma.companySettings.findFirst({
      where: { tenantId: req.user.tenantId },
      select: { eskizEmail: true, eskizPassword: true, eskizToken: true, eskizTokenExpiresAt: true, eskizSender: true }
    });
    const hasCreds = !!(s && s.eskizEmail && s.eskizPassword);
    // "Ulangan" = login muvaffaqiyatli o'tgan va token hali amalda
    const connected = hasCreds && !!s.eskizToken && !!s.eskizTokenExpiresAt && new Date(s.eskizTokenExpiresAt) > new Date();
    const out = {
      connected,
      configured: hasCreds,
      email: (s && s.eskizEmail) || '',
      sender: (s && s.eskizSender) || '',
      defaultSender: eskiz.DEFAULT_SENDER,
      has_password: !!(s && s.eskizPassword),
      callbackConfigured: !!(await sms.callbackUrlFor(req.user.tenantId))
    };
    if (hasCreds && req.query.balance === '1') out.balance = await eskiz.getBalance(req.user.tenantId);
    res.json(out);
  } catch (e) { next(e); }
});

// PATCH /api/sms/settings { email, password, sender }
// email = '' → Eskiz uziladi (login, parol, token o'chiriladi).
// password bo'sh/yo'q → saqlangan parol qoladi.
router.patch('/settings', requireRole('admin'), async (req, res, next) => {
  try {
    const { email, password, sender } = req.body || {};
    if (email !== undefined && typeof email !== 'string') return res.status(400).json({ message: "Email satr bo'lishi kerak" });
    if (password !== undefined && password !== null && typeof password !== 'string') return res.status(400).json({ message: "Parol satr bo'lishi kerak" });
    if (sender !== undefined && sender !== null && typeof sender !== 'string') return res.status(400).json({ message: "Jo'natuvchi nomi satr bo'lishi kerak" });

    const tenantId = req.user.tenantId;
    const s = await prisma.companySettings.upsert({ where: { tenantId }, update: {}, create: { tenantId }, select: { id: true, eskizEmail: true, eskizPassword: true } });

    const data = {};
    const em = email === undefined ? undefined : email.trim();
    if (em === '') {
      Object.assign(data, { eskizEmail: null, eskizPassword: null, eskizToken: null, eskizTokenExpiresAt: null });
    } else {
      if (em !== undefined) {
        if (em.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return res.status(400).json({ message: "Eskiz email noto'g'ri" });
        data.eskizEmail = em;
      }
      if (typeof password === 'string' && password !== '') {
        if (password.length > 200) return res.status(400).json({ message: 'Parol juda uzun' });
        data.eskizPassword = password;
      }
    }
    if (sender !== undefined) {
      const sd = (sender || '').trim();
      if (sd && !/^[A-Za-z0-9]{3,11}$/.test(sd) && !/^\d{3,15}$/.test(sd)) {
        return res.status(400).json({ message: "Jo'natuvchi nomi 3–11 ta lotin harfi/raqam (yoki faqat raqam) bo'lishi kerak" });
      }
      data.eskizSender = sd || null;
    }

    // Login ma'lumoti o'zgarsa — eski token boshqa hisobga tegishli bo'lishi
    // mumkin, uni tashlab yuboramiz.
    const credsChanged = ('eskizEmail' in data && data.eskizEmail !== s.eskizEmail) ||
      ('eskizPassword' in data && data.eskizPassword !== s.eskizPassword);
    if (credsChanged) Object.assign(data, { eskizToken: null, eskizTokenExpiresAt: null });

    await prisma.companySettings.update({ where: { id: s.id }, data });

    const after = await prisma.companySettings.findFirst({ where: { id: s.id }, select: { eskizEmail: true, eskizPassword: true, eskizSender: true } });
    let connected = false, loginError = null;
    if (after.eskizEmail && after.eskizPassword) {
      try {
        await eskiz.getToken(tenantId, { force: credsChanged });
        connected = true;
      } catch (e) {
        if (!(e instanceof eskiz.EskizError)) throw e;
        loginError = e.message;
      }
    }
    res.json({
      ok: true,
      connected,
      loginError,
      email: after.eskizEmail || '',
      sender: after.eskizSender || '',
      has_password: !!after.eskizPassword,
      message: !after.eskizEmail ? 'Eskiz uzildi'
        : connected ? "Saqlandi — Eskiz'ga muvaffaqiyatli ulandi" : `Saqlandi, lekin ulanib bo'lmadi: ${loginError}`
    });
  } catch (e) { next(e); }
});

// POST /api/sms/test { phone, text? } — sozlamani tekshirish uchun
router.post('/test', requireRole('admin'), rateLimiter(10, 60000), async (req, res, next) => {
  try {
    const { phone, text } = req.body || {};
    if (typeof phone !== 'string' && typeof phone !== 'number') return res.status(400).json({ message: 'Telefon raqamini kiriting' });
    const to = eskiz.toSmsPhone(phone);
    if (!to) return res.status(400).json({ message: "Telefon raqami noto'g'ri (998XXXXXXXXX)" });
    // Test akkauntda faqat Eskiz'ning tayyor test matni o'tadi
    const body = text === undefined || text === null || text === '' ? 'Bu Eskiz dan test' : text;
    const err = sms.validateText(body);
    if (err) return res.status(400).json({ message: err });
    return await sendSingle(req, res, { phone: to, text: body, clientId: null });
  } catch (e) { next(e); }
});

/** Bitta SMS: yozuv → Eskiz → natija. Javob doim yozuv bilan qaytadi. */
async function sendSingle(req, res, { phone, text, clientId }) {
  const tenantId = req.user.tenantId;
  const msg = await prisma.smsMessage.create({
    data: { tenantId, clientId, phone, text, status: 'queued', sentById: req.user.id }
  });
  try {
    const r = await eskiz.sendSms(tenantId, { phone, text, callbackUrl: await sms.callbackUrlFor(tenantId) });
    const upd = await prisma.smsMessage.update({
      where: { id: msg.id },
      data: { status: 'sent', providerId: r.id || null, error: null }
    });
    // Operator mijozga SMS yozdi — lid taymeri to'xtaydi (ommaviy rassilka hisoblanmaydi)
    if (clientId) require('../services/dealSignals').markFirstResponse({ tenantId, clientId: Number(clientId), via: 'sms' }).catch(() => {});
    return res.json({ ok: true, message: upd });
  } catch (e) {
    if (!(e instanceof eskiz.EskizError)) {
      await prisma.smsMessage.update({ where: { id: msg.id }, data: { status: 'failed', error: 'Ichki xatolik' } }).catch(() => {});
      throw e;
    }
    await prisma.smsMessage.update({ where: { id: msg.id }, data: { status: 'failed', error: e.message.slice(0, 300) } });
    return sendEskizError(res, e);
  }
}

// ═══════════════════════ BITTA SMS ═══════════════════════

// POST /api/sms/send { clientId } | { phone }, text
router.post('/send', requirePermission('sms.send'), rateLimiter(30, 60000), async (req, res, next) => {
  try {
    const { clientId, phone, text } = req.body || {};
    const err = sms.validateText(text);
    if (err) return res.status(400).json({ message: err });

    let to = null, cid = null, client = null;
    if (clientId !== undefined && clientId !== null && clientId !== '') {
      cid = parseId(clientId);
      if (!cid) return res.status(400).json({ message: "clientId noto'g'ri" });
      client = await prisma.client.findFirst({
        where: { id: cid, tenantId: req.user.tenantId },
        select: { id: true, name: true, city: true, phone: true, phone2: true }
      });
      if (!client) return res.status(404).json({ message: 'Mijoz topilmadi' });
      to = eskiz.toSmsPhone(client.phone) || eskiz.toSmsPhone(client.phone2);
      if (!to) return res.status(400).json({ message: "Mijozning telefon raqami SMS uchun yaroqsiz" });
    } else {
      if (typeof phone !== 'string' && typeof phone !== 'number') return res.status(400).json({ message: 'clientId yoki telefon raqami kerak' });
      to = eskiz.toSmsPhone(phone);
      if (!to) return res.status(400).json({ message: "Telefon raqami noto'g'ri (998XXXXXXXXX)" });
    }
    const body = sms.renderText(text, { name: client ? client.name : '', city: client ? client.city : '', phone: to });
    if (!body) return res.status(400).json({ message: "SMS matni bo'sh" });
    return await sendSingle(req, res, { phone: to, text: body, clientId: cid });
  } catch (e) { next(e); }
});

// GET /api/sms/messages?page&limit&clientId&status&campaignId
// sms.campaign huquqi borlar — kompaniyaning barcha SMS tarixi; qolganlar — faqat o'zi yuborganlari.
router.get('/messages', async (req, res, next) => {
  try {
    const { page, limit, skip, take } = parsePagination(req.query, 30, 100);
    const where = { tenantId: req.user.tenantId };
    if (req.query.clientId !== undefined && req.query.clientId !== '') {
      const cid = parseId(req.query.clientId);
      if (!cid) return res.status(400).json({ message: "clientId noto'g'ri" });
      where.clientId = cid;
    }
    if (req.query.campaignId !== undefined && req.query.campaignId !== '') {
      const cid = parseId(req.query.campaignId);
      if (!cid) return res.status(400).json({ message: "campaignId noto'g'ri" });
      where.campaignId = cid;
    }
    if (req.query.status !== undefined && req.query.status !== '') {
      if (!['queued', 'sent', 'delivered', 'failed'].includes(req.query.status)) return res.status(400).json({ message: "status noto'g'ri" });
      where.status = req.query.status;
    }
    if (!hasPermission(req.user, 'sms.campaign')) where.sentById = req.user.id;

    const [total, rows] = await Promise.all([
      prisma.smsMessage.count({ where }),
      prisma.smsMessage.findMany({
        where, orderBy: { id: 'desc' }, skip, take,
        select: {
          id: true, campaignId: true, clientId: true, phone: true, text: true, status: true, error: true,
          sentById: true, createdAt: true, updatedAt: true, campaign: { select: { id: true, name: true } }
        }
      })
    ]);
    const clientIds = [...new Set(rows.map(r => r.clientId).filter(Boolean))];
    const clients = clientIds.length
      ? await prisma.client.findMany({ where: { id: { in: clientIds }, tenantId: req.user.tenantId }, select: { id: true, name: true } })
      : [];
    const names = new Map(clients.map(c => [c.id, c.name]));
    res.json({
      messages: rows.map(r => ({ ...r, clientName: r.clientId ? (names.get(r.clientId) || null) : null })),
      pagination: buildPaginationMeta(total, page, limit)
    });
  } catch (e) { next(e); }
});

// ═══════════════════════ RASSILKALAR ═══════════════════════

router.use(['/preview', '/campaigns'], requirePermission('sms.campaign'));

// POST /api/sms/preview { filter, text }
router.post('/preview', rateLimiter(60, 60000), async (req, res, next) => {
  try {
    const { filter: rawFilter, text } = req.body || {};
    const err = sms.validateText(text);
    if (err) return res.status(400).json({ message: err });
    const pf = sms.parseFilter(rawFilter);
    if (pf.error) return res.status(400).json({ message: pf.error });

    const { recipients, capped } = await sms.resolveRecipients(req.user, pf.filter);
    let totalSegments = 0, maxSegments = 0;
    for (const r of recipients) {
      const seg = sms.smsSegments(sms.renderText(text, r)).segments;
      totalSegments += seg;
      if (seg > maxSegments) maxSegments = seg;
    }
    const tpl = sms.smsSegments(recipients.length ? sms.renderText(text, recipients[0]) : text);
    res.json({
      count: recipients.length,
      capped,
      segments: tpl.segments,
      encoding: tpl.encoding,
      length: tpl.length,
      maxSegments,
      totalSegments,
      sample: recipients.slice(0, 5).map(r => ({
        name: r.name,
        phone: sms.maskPhone(r.phone),
        text: sms.renderText(text, r)
      }))
    });
  } catch (e) { next(e); }
});

// GET /api/sms/campaigns?page&limit
router.get('/campaigns', async (req, res, next) => {
  try {
    const { page, limit, skip, take } = parsePagination(req.query, 20, 100);
    const where = { tenantId: req.user.tenantId };
    const [total, rows] = await Promise.all([
      prisma.smsCampaign.count({ where }),
      prisma.smsCampaign.findMany({ where, orderBy: { id: 'desc' }, skip, take, select: CAMPAIGN_SELECT })
    ]);
    res.json({ campaigns: rows.map(campaignOut), pagination: buildPaginationMeta(total, page, limit) });
  } catch (e) { next(e); }
});

// POST /api/sms/campaigns { name, text, filter } — qoralama
router.post('/campaigns', rateLimiter(30, 60000), async (req, res, next) => {
  try {
    const { name, text, filter: rawFilter } = req.body || {};
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ message: 'Rassilka nomini kiriting' });
    if (name.trim().length > 120) return res.status(400).json({ message: 'Nom 120 belgidan oshmasin' });
    const err = sms.validateText(text);
    if (err) return res.status(400).json({ message: err });
    const pf = sms.parseFilter(rawFilter);
    if (pf.error) return res.status(400).json({ message: pf.error });

    const { recipients } = await sms.resolveRecipients(req.user, pf.filter);
    const c = await prisma.smsCampaign.create({
      data: {
        tenantId: req.user.tenantId,
        name: name.trim(),
        text,
        filter: JSON.stringify(pf.filter),
        status: 'draft',
        total: recipients.length,
        createdById: req.user.id
      },
      select: CAMPAIGN_SELECT
    });
    res.status(201).json({ ok: true, campaign: campaignOut(c) });
  } catch (e) { next(e); }
});

async function loadCampaign(req) {
  const id = parseId(req.params.id);
  if (!id) return null;
  return prisma.smsCampaign.findFirst({ where: { id, tenantId: req.user.tenantId }, select: CAMPAIGN_SELECT });
}

// GET /api/sms/campaigns/:id?page&limit&status
router.get('/campaigns/:id', async (req, res, next) => {
  try {
    const c = await loadCampaign(req);
    if (!c) return res.status(404).json({ message: 'Rassilka topilmadi' });
    const { page, limit, skip, take } = parsePagination(req.query, 50, 200);
    const where = { campaignId: c.id, tenantId: req.user.tenantId };
    if (req.query.status) {
      if (!['queued', 'sent', 'delivered', 'failed'].includes(req.query.status)) return res.status(400).json({ message: "status noto'g'ri" });
      where.status = req.query.status;
    }
    const [total, messages] = await Promise.all([
      prisma.smsMessage.count({ where }),
      prisma.smsMessage.findMany({
        where, orderBy: { id: 'asc' }, skip, take,
        select: { id: true, clientId: true, phone: true, text: true, status: true, error: true, updatedAt: true }
      })
    ]);
    res.json({ campaign: campaignOut(c), messages, pagination: buildPaginationMeta(total, page, limit) });
  } catch (e) { next(e); }
});

// POST /api/sms/campaigns/:id/send — faqat qoralamadan, bir marta
router.post('/campaigns/:id/send', rateLimiter(10, 60000), async (req, res, next) => {
  try {
    const c = await loadCampaign(req);
    if (!c) return res.status(404).json({ message: 'Rassilka topilmadi' });
    if (c.status !== 'draft') {
      return res.status(409).json({ message: "Bu rassilka allaqachon yuborilgan yoki bekor qilingan", status: c.status });
    }
    const s = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId }, select: { eskizEmail: true, eskizPassword: true } });
    if (!s || !s.eskizEmail || !s.eskizPassword) {
      return res.status(400).json({ message: "Eskiz ulanmagan — avval Sozlamalar bo'limida Eskiz login va parolini kiriting." });
    }
    const pf = sms.parseFilter(c.filter);
    if (pf.error) return res.status(400).json({ message: pf.error });
    // Qabul qiluvchilar YUBORAYOTGAN foydalanuvchi huquqi bilan yig'iladi
    const { recipients } = await sms.resolveRecipients(req.user, pf.filter);
    if (!recipients.length) return res.status(400).json({ message: "Filtr bo'yicha SMS yuboriladigan mijoz topilmadi" });

    // Atomik o'tish: ikki marta bosilsa ham faqat bittasi o'tadi
    const claim = await prisma.smsCampaign.updateMany({
      where: { id: c.id, tenantId: req.user.tenantId, status: 'draft' },
      data: { status: 'sending', startedAt: new Date(), total: recipients.length, sent: 0, delivered: 0, failed: 0 }
    });
    if (!claim.count) return res.status(409).json({ message: 'Bu rassilka allaqachon yuborilmoqda' });

    try {
      for (let i = 0; i < recipients.length; i += 1000) {
        await prisma.smsMessage.createMany({
          data: recipients.slice(i, i + 1000).map(r => ({
            tenantId: req.user.tenantId,
            campaignId: c.id,
            clientId: r.clientId,
            phone: r.phone,
            text: sms.renderText(c.text, r),
            status: 'queued',
            sentById: req.user.id
          }))
        });
      }
    } catch (e) {
      // Navbat to'liq yozilmadi — yarim rassilka ketmasin
      await prisma.smsMessage.deleteMany({ where: { campaignId: c.id, status: 'queued', providerId: null } }).catch(() => {});
      await prisma.smsCampaign.update({ where: { id: c.id }, data: { status: 'draft', startedAt: null } }).catch(() => {});
      throw e;
    }

    sms.startCampaign(c.id);
    const fresh = await prisma.smsCampaign.findUnique({ where: { id: c.id }, select: CAMPAIGN_SELECT });
    sms.emitProgress({ ...fresh, tenantId: req.user.tenantId });
    res.status(202).json({ ok: true, campaign: campaignOut(fresh) });
  } catch (e) { next(e); }
});

// POST /api/sms/campaigns/:id/cancel
router.post('/campaigns/:id/cancel', async (req, res, next) => {
  try {
    const c = await loadCampaign(req);
    if (!c) return res.status(404).json({ message: 'Rassilka topilmadi' });
    const r = await prisma.smsCampaign.updateMany({
      where: { id: c.id, tenantId: req.user.tenantId, status: { in: ['draft', 'sending'] } },
      data: { status: 'cancelled', finishedAt: new Date() }
    });
    if (!r.count) return res.status(409).json({ message: 'Rassilka allaqachon yakunlangan', status: c.status });
    // Hali olinmagan navbat yopiladi; yuborilayotgan partiya o'z natijasini yozadi
    await prisma.smsMessage.updateMany({
      where: { campaignId: c.id, status: 'queued', providerId: null },
      data: { status: 'failed', error: 'Rassilka bekor qilindi' }
    });
    const fresh = await sms.recount(c.id);
    sms.emitProgress(fresh);
    res.json({ ok: true, campaign: campaignOut(await loadCampaign(req)) });
  } catch (e) { next(e); }
});

// Server qayta ishga tushganda tugallanmagan rassilkalarni davom ettirish.
// Baza ulanmagan bo'lsa scheduleResume o'zi keyinroq qayta urinadi.
// Modul tarifda yo'q bo'lsa (marshrutlar baribir 404) — fon ishi ham yo'q.
if (hasModule('sms')) {
  setImmediate(() => { try { sms.scheduleResume(); } catch (_) { /* jim */ } });
}

module.exports = router;
