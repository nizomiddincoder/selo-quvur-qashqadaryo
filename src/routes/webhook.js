const express = require('express');
// Yuboraman.uz lead qabul qilish HAR BIR tarifda ochiq — u CRM yadrosining
// bir qismi. Kanal webhook'lari esa o'z moduli yoqilganda ishlaydi.
const { requireModule } = require('../config/edition')

const router = express.Router();
const crypto = require('crypto');
const supabase = require('../config/supabase');
const prisma = require('../config/database');
const leadService = require('../services/leadService');
const { webhookIPWhitelist, rateLimiter } = require('../middleware/security');
const { logAudit, getAuditContext } = require('../middleware/auditLog');
const { sendServerError } = require('../utils/response');

/**
 * Meta (Facebook/Instagram) X-Hub-Signature-256 xavfsizlik imzosini tekshirish middleware.
 * Bu so'rov aynan Meta platformasidan kelayotganini kafolatlaydi.
 */
function verifyWebhookToken(req, res, next) {
  // GET so'rovi (tasdiqlash) uchun xavfsizlik tekshiruvini o'tkazib yuboramiz
  if (req.method === 'GET') return next();

  console.log(`[Signature Check] POST so'rov keldi. URL: ${String(req.originalUrl || '').replace(/\/[A-Za-z0-9_-]{20,}(?=\/|\?|$)/g, '/[REDACTED]').replace(/([?&]token=)[^&]+/g, '$1[REDACTED]')}`);

  const signature = req.headers['x-hub-signature-256'];
  const appSecret = process.env.APP_SECRET;

  // Agar server muhitida APP_SECRET o'rnatilmagan bo'lsa, tekshiruvni chetlab o'tamiz (faqat dev/test uchun)
  if (!appSecret) {
    if (process.env.NODE_ENV === 'production') {
      console.error('[Meta Webhook Secure] APP_SECRET o\'rnatilmagan — signature tekshiruvi majburiy.');
      return res.status(500).json({ error: 'Internal configuration error: APP_SECRET is missing.' });
    }
    console.warn('[Signature Check] APP_SECRET o\'rnatilmagan — signature tekshiruvi o\'tkavib yuborildi.');
    return next();
  }

  if (!signature) {
    console.error('[Meta Webhook Secure] Signature xabari headerlarda topilmadi.');
    return res.status(401).json({ error: 'Signature is missing.' });
  }

  try {
    const elements = signature.split('=');
    const signatureHash = elements[1];
    
    // rawBody ni crypto yordamida appSecret orqali hashlaymiz
    const expectedHash = crypto
      .createHmac('sha256', appSecret)
      .update(req.rawBody || '')
      .digest('hex');

    const sigBuffer = Buffer.from(signatureHash || '', 'hex');
    const expectedBuffer = Buffer.from(expectedHash, 'hex');

    if (
      sigBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
    ) {
      console.error('[Meta Webhook Secure] Signature mos kelmadi (Signature Mismatch).');
      return res.status(401).json({ error: 'Signature mismatch.' });
    }

    next();
  } catch (error) {
    console.error('[Meta Webhook Secure] Imzoni tekshirishda xatolik:', error.message);
    return res.status(500).json({ error: 'Internal signature verification error.' });
  }
}

// Tenant qaysi tashkilotga tegishli ekanini so'rovdagi token orqali aniqlaydi.
// Har bir kompaniya o'zining noyob, taxmin qilib bo'lmaydigan Tenant.webhookToken
// qiymatini o'z integratsiya URL manzilida ishlatadi — bu ham marshrutlash,
// ham autentifikatsiya vazifasini bajaradi (uzun tasodifiy token = maxfiy kalit).
async function resolveTenantByWebhookToken(token) {
  if (!token) return null;
  try {
    const tenant = await prisma.tenant.findUnique({ where: { webhookToken: token } });
    return tenant || null;
  } catch (e) {
    return null;
  }
}

// Xavfsizlik Middleware: Tokenni tekshirish (Make/Zapier webhook uchun)
// SECURITY: bu tekshiruv ilgari faqat ogohlantirish berib, token noto'g'ri
// yoki umuman yuborilmagan bo'lsa ham so'rovni QABUL QILAVERAR edi ("Vaqtincha
// ochiq" holatda qolib ketgan) — ya'ni bu webhook manzilini bilgan har qanday
// kishi soxta lead/mijoz kirita olardi. Endi token noto'g'ri bo'lsa so'rov rad
// etiladi. Token avval bir tashkilotning webhookToken'iga solishtiriladi;
// mos kelmasa, eski (bitta-tashkilotli o'rnatish davridan qolgan)
// WEBHOOK_SECRET_TOKEN muhit o'zgaruvchisiga solishtiriladi (tenant 1 uchun).
const verifyMakeToken = async (req, res, next) => {
  const headerToken = req.header('X-CRM-Webhook-Token') || req.header('X-Yuboraman-Token');
  const queryToken = req.query.token;
  const paramToken = req.params.token;

  const token = headerToken || queryToken || paramToken;
  if (!token) {
    return res.status(401).json({ error: 'Invalid or missing webhook token' });
  }

  const tenant = await resolveTenantByWebhookToken(token);
  if (tenant) {
    req.tenantId = tenant.id;
    return next();
  }

  const legacySecret = process.env.WEBHOOK_SECRET_TOKEN;
  if (legacySecret && token === legacySecret) {
    req.tenantId = 1;
    return next();
  }

  console.warn('[Webhook Secure] Noto\'g\'ri yoki mavjud bo\'lmagan token bilan so\'rov rad etildi.');
  return res.status(401).json({ error: 'Invalid or missing webhook token' });
};

// Xavfsizlik Middleware: Tokenni tekshirish (Yuboraman.uz webhook uchun)
// SECURITY: xuddi yuqoridagi kabi — ilgari token tekshiruvi shart emas edi.
const verifyYuboramanToken = async (req, res, next) => {
  const headerToken = req.header('X-Yuboraman-Token') || req.header('X-CRM-Webhook-Token');
  const queryToken = req.query.token;
  const paramToken = req.params.token;

  const token = headerToken || queryToken || paramToken;
  if (!token) {
    return res.status(401).json({ error: 'Invalid or missing webhook token' });
  }

  const tenant = await resolveTenantByWebhookToken(token);
  if (tenant) {
    req.tenantId = tenant.id;
    return next();
  }

  const legacySecret = process.env.YUBORAMAN_SECRET_TOKEN;
  if (legacySecret && token === legacySecret) {
    req.tenantId = 1;
    return next();
  }

  console.warn('[Yuboraman Webhook] Noto\'g\'ri yoki mavjud bo\'lmagan token bilan so\'rov rad etildi.');
  return res.status(401).json({ error: 'Invalid or missing webhook token' });
};

// POST /api/webhook/lead (Make/Zapier uchun)
router.post('/lead/:token?', verifyMakeToken, async (req, res, next) => {
  const startTime = Date.now();
  try {
    const broadcast = req.app.get('broadcast');
    
    // Universal lead handler
    const result = await leadService.handleUniversalLead('make', req.body, broadcast, req.tenantId);
    
    // Dublikat (bitta mijoz = bitta kartochka): mavjud kartochkaga yozildi.
    // 200 qaytaramiz — 409 da ba'zi provayderlar so'rovni qayta-qayta yuboradi.
    if (result.duplicate) {
      try { logAudit('LEAD_DUPLICATE_MAKE', `Deal ID: ${result.deal.id}${result.retry ? ' (texnik qayta yuborish)' : ''}`, null, null, req.ip || ''); } catch (_) {}
      return res.status(200).json({
        success: true,
        status: 'duplicate',
        message: result.retry ? 'Lead allaqachon qabul qilingan' : 'Dublikat lead — mavjud kartochkaga yozildi',
        dealId: result.deal.id,
        clientId: result.client.id
      });
    }

    // Test lead (dry run) bo'lsa, 200 OK qaytaramiz va audit logni chetlab o'tamiz
    if (result.isTest) {
      console.log('[Make Webhook] Test lead muvaffaqiyatli aniqlandi (Dry run).');
      return res.status(200).json({
        success: true,
        message: 'Test lead processed successfully (dry run)',
        isTest: true
      });
    }

    // Audit Log
    try {
      logAudit(
        'LEAD_RECEIVED_MAKE',
        `Client ID: ${result.client.id}, Deal ID: ${result.deal ? result.deal.id : 'N/A'}, Form: ${result.deal ? result.deal.productName : 'N/A'}`,
        null, null,
        req.ip || ''
      );
    } catch (auditErr) {
      console.warn('[Make Webhook Warn] Audit log yozishda xato:', auditErr.message);
    }

    return res.status(201).json({
      message: result.deal ? 'Lead muvaffaqiyatli qabul qilindi va sdelkaga aylantirildi' : 'Lead (raqamsiz) faqat mijoz sifatida yaratildi',
      dealId: result.deal ? result.deal.id : null,
      clientId: result.client.id
    });

  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`[Make Webhook POST Error] Duration: ${duration}ms. Error:`, error.message);
    
    const status = error.statusCode || 500;
    if (status === 409) {
      return res.status(409).json({ error: error.message, status: 'duplicate' });
    }
    if (status >= 500) {
      return sendServerError(res, error);
    }
    return res.status(status).json({ error: error.message || 'Internal Server Error' });
  }
});

// POST /api/webhook/yuboraman (Yuboraman.uz uchun universal lead qabul qilish)
router.post('/yuboraman/:token?', verifyYuboramanToken, async (req, res) => {
  const startTime = Date.now();
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`[Yuboraman Webhook POST] So'rov keldi! Vaqt: ${new Date().toISOString()}`);
  // SECURITY: Production'da request body loglanmaydi — PII (telefon, ism) sizib chiqishi mumkin
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[Yuboraman Webhook POST] Body:`, JSON.stringify(req.body));
  } else {
    console.log(`[Yuboraman Webhook POST] So'rov qabul qilindi (body loglash production'da o'chirilgan)`);
  }
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  try {
    const broadcast = req.app.get('broadcast');
    
    // Asosiy lead ishlash xizmatini chaqiramiz
    const result = await leadService.handleUniversalLead('yuboraman', req.body, broadcast, req.tenantId);
    
    // Dublikat (bitta mijoz = bitta kartochka): mavjud kartochkaga yozildi.
    // 200 qaytaramiz — 409 da ba'zi provayderlar so'rovni qayta-qayta yuboradi.
    if (result.duplicate) {
      try { logAudit('LEAD_DUPLICATE_YUBORAMAN', `Deal ID: ${result.deal.id}${result.retry ? ' (texnik qayta yuborish)' : ''}`, null, null, req.ip || ''); } catch (_) {}
      return res.status(200).json({
        success: true,
        status: 'duplicate',
        message: result.retry ? 'Lead allaqachon qabul qilingan' : 'Dublikat lead — mavjud kartochkaga yozildi',
        dealId: result.deal.id,
        clientId: result.client.id
      });
    }

    // Test lead (dry run) bo'lsa, 200 OK qaytaramiz va audit logni chetlab o'tamiz
    if (result.isTest) {
      console.log('[Yuboraman Webhook] Test lead muvaffaqiyatli aniqlandi (Dry run).');
      return res.status(200).json({
        success: true,
        message: 'Test lead processed successfully (dry run)',
        isTest: true
      });
    }

    // Audit log
    try {
      logAudit(
        'LEAD_RECEIVED_YUBORAMAN',
        `Client ID: ${result.client.id}, Deal ID: ${result.deal ? result.deal.id : 'N/A'}, Form: ${result.deal ? result.deal.productName : 'N/A'}`,
        null, null,
        req.ip || ''
      );
    } catch (auditErr) {
      console.warn('[Yuboraman Webhook Warn] Audit log yozishda xato:', auditErr.message);
    }

    const duration = Date.now() - startTime;
    console.log(`[Yuboraman Webhook POST Success] Muvaffaqiyatli yakunlandi. Deal ID: ${result.deal ? result.deal.id : 'N/A'}. Duration: ${duration}ms`);

    return res.status(200).json({
      success: true,
      message: result.deal ? 'Lead muvaffaqiyatli qabul qilindi' : 'Lead (raqamsiz) faqat mijoz sifatida yaratildi',
      dealId: result.deal ? result.deal.id : null,
      clientId: result.client.id
    });

  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`[Yuboraman Webhook POST Error] Xatolik yuz berdi. Duration: ${duration}ms. Error:`, error.message);

    // Xato turiga qarab javob qaytaramiz
    const status = error.statusCode || 500;
    
    if (status === 409) {
      // Dublikat lead bo'lsa, 409 Conflict qaytaramiz
      return res.status(409).json({
        success: false,
        status: 'duplicate',
        message: error.message,
        duplicateDealId: error.duplicateDealId
      });
    }

    if (status >= 500) {
      return sendServerError(res, error);
    }
    return res.status(status).json({
      success: false,
      error: error.message || 'Internal Server Error'
    });
  }
});

// ==========================================
// SAYT FORMASI (src/services/siteForm.js)
// POST /api/webhook/site/<siteFormKey> — saytdagi formadan ariza.
// Kalit ochiq (sayt kodida ko'rinadi), shuning uchun asosiy webhookToken
// emas: faqat lead yaratadi. Har qanday saytdan kelishi mumkin (CORS *),
// agar admin domenlarni cheklamagan bo'lsa.
// ==========================================
const siteForm = require('../services/siteForm');
const { hasIntegration } = require('../config/edition');

const escHtml = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function siteCors(req, res, domains) {
  const origin = req.get('origin');
  res.removeHeader('Access-Control-Allow-Origin');
  // Domenlar cheklangan bo'lsa — faqat ruxsat etilgan saytga CORS ochiladi
  if (origin && siteForm.hostAllowed(siteForm.normalizeHost(origin), domains)) {
    res.set('Access-Control-Allow-Origin', domains.length ? origin : '*');
  } else if (!domains.length) {
    res.set('Access-Control-Allow-Origin', '*');
  }
  // Sessiya cookie'si hech qachon kerak emas
  res.removeHeader('Access-Control-Allow-Credentials');
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Max-Age', '86400');
}

// Oddiy HTML <form> (JS'siz) yuborganda brauzer sahifa kutadi, fetch — JSON
function wantsHtml(req) {
  return !req.xhr && !!req.is(['application/x-www-form-urlencoded', 'multipart/form-data']) && req.accepts(['json', 'html']) === 'html';
}

// Saytlar formani turli ko'rinishda yuboradi. JSON va urlencoded'ni global
// parser o'qiydi; bu yerda qolgan ikkitasi:
//  • multipart/form-data — konstruktorlar, fetch(url, { body: new FormData(f) }),
//    fayl maydonli formalar (fayllar o'qilmaydi, tashlab yuboriladi);
//  • text/plain — sendBeacon / no-cors fetch (ichida JSON yoki a=1&b=2).
const multer = require('multer');
const discardFiles = {
  _handleFile(req, file, cb) { file.stream.on('error', cb); file.stream.on('end', () => cb(null, { size: 0 })); file.stream.resume(); },
  _removeFile(req, file, cb) { cb(null); }
};
const siteMultipart = multer({ storage: discardFiles, limits: { fields: 80, fieldSize: 20000, files: 10, fileSize: 10 * 1024 * 1024, parts: 100 } }).any();
const siteText = express.text({ type: 'text/*', limit: '100kb' });
function siteBody(req, res, next) {
  if (req.is('multipart/form-data')) {
    return siteMultipart(req, res, (err) => {
      if (err) console.warn(`[Sayt formasi] multipart o'qilmadi: ${err.code || err.message}`);
      if (!req.body || typeof req.body !== 'object') req.body = {};
      next();
    });
  }
  if (req.is('text/*')) {
    return siteText(req, res, (err) => { req.body = err ? {} : siteForm.parseTextBody(req.body); next(); });
  }
  next();
}

function sitePage(res, status, { ok, text, back }) {
  // Javob sahifasi saytga qaytish havolasi bilan — boshqa resurs yuklamaydi
  res.status(status).type('html').send(`<!doctype html><html lang="uz"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${ok ? 'Ariza qabul qilindi' : 'Xatolik'}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#F8FAFC;color:#0F172A}
.b{max-width:420px;margin:16px;padding:32px 28px;background:#fff;border-radius:16px;box-shadow:0 10px 30px rgba(15,23,42,.08);text-align:center}
.i{font-size:44px;line-height:1}.t{font-size:20px;font-weight:700;margin:14px 0 6px}.m{color:#475569;font-size:15px;line-height:1.5}
a{display:inline-block;margin-top:20px;color:#2563EB;font-weight:600;text-decoration:none}</style></head>
<body><div class="b"><div class="i">${ok ? '✅' : '⚠️'}</div><div class="t">${ok ? 'Rahmat! Arizangiz qabul qilindi' : 'Ariza yuborilmadi'}</div>
<div class="m">${escHtml(text)}</div>${back ? `<a href="${escHtml(back)}">← Saytga qaytish</a>` : ''}</div></body></html>`);
}

// Ochiq manzil: sessiya yo'q, shuning uchun tarif KALIT egasi tenantdan
// (site.tenant.plan) — build tarifi (EDITION) emas, SaaS'da har korxona o'z tarifi.
router.options('/site/:key', async (req, res) => {
  const site = await siteForm.resolveKey(req.params.key);
  if (site && !hasIntegration('website', site.tenant)) return res.status(404).end();
  siteCors(req, res, site ? site.domains : []);
  res.status(204).end();
});

// Bitta IP'dan daqiqasiga 10 ta ariza — odam uchun yetarli, bot uchun to'siq
const SITE_RATE = Number(process.env.SITE_FORM_RATE_LIMIT) || 10;
// 429 javobini ham sayt o'qiy olsin (aks holda brauzer "tarmoq xatosi" deydi)
const siteCorsBase = (req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); };
router.post('/site/:key', siteCorsBase, rateLimiter(SITE_RATE, 60000), siteBody, async (req, res) => {
  const html = wantsHtml(req);
  const referer = req.get('referer');
  const back = referer && /^https?:\/\//i.test(referer) ? referer : null;
  const fail = (status, text) => {
    if (html) return sitePage(res, status, { ok: false, text, back });
    return res.status(status).json({ success: false, error: text, message: text });
  };

  let site;
  try { site = await siteForm.resolveKey(req.params.key); } catch (_) { site = null; }
  if (!site) return fail(404, "Forma manzili noto'g'ri yoki eskirgan");
  // Tarif tenantning o'zidan: integratsiya yo'q tarifda manzil "yo'q" (404)
  if (!hasIntegration('website', site.tenant)) return fail(404, "Forma manzili noto'g'ri yoki eskirgan");
  siteCors(req, res, site.domains);

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (siteForm.isProbe(body)) return res.status(200).send('ok');

  const from = siteForm.requestHost(req);
  // Rad etilgan ariza sababi — Integratsiyalar sahifasida ko'rinadi (faqat maydon nomlari)
  const reject = (status, text, reason) => {
    console.warn(`[Sayt formasi] Rad etildi (tenant ${site.tenantId}): ${reason}; turi=${req.get('content-type') || '-'}; maydonlar=${Object.keys(body).join(',').slice(0, 300) || '-'}; sayt=${from || '-'}`);
    siteForm.recordReject(site.tenantId, { reason, fields: Object.keys(body), contentType: req.get('content-type'), from });
    return fail(status, text);
  };
  if (!siteForm.hostAllowed(from, site.domains)) {
    return reject(403, "Bu saytdan ariza qabul qilinmaydi", `ruxsat etilmagan sayt (${from || 'manzil noma\'lum'})`);
  }

  const ok = () => {
    const to = siteForm.safeRedirect(body._redirect, req, site.domains);
    if (html && to) return res.redirect(303, to);
    if (html) return sitePage(res, 200, { ok: true, text: "Tez orada siz bilan bog'lanamiz.", back });
    return res.status(200).json({ success: true, message: 'Arizangiz qabul qilindi' });
  };

  // Bot yashirin maydonni to'ldirgan — "muvaffaqiyat" deymiz (bot bilmasin), lekin saqlamaymiz
  if (siteForm.isBot(body)) {
    console.warn(`[Sayt formasi] Spam (yashirin maydon to'ldirilgan) — tashlab yuborildi (tenant ${site.tenantId})`);
    return ok();
  }

  const payload = siteForm.cleanPayload(body, { referer });
  const parsed = leadService.parseLeadPayload('website', payload);
  const digits = String(parsed.phone || '').replace(/\D/g, '');
  if (digits.length < 9) {
    return reject(400, "Telefon raqamingizni to'liq kiriting",
      Object.keys(body).length ? 'telefon raqami topilmadi' : "forma bo'sh keldi (ma'lumot o'qilmadi)");
  }

  try {
    const result = await leadService.handleUniversalLead('website', payload, req.app.get('broadcast'), site.tenantId);
    try {
      logAudit(result.duplicate ? 'LEAD_DUPLICATE_WEBSITE' : 'LEAD_RECEIVED_WEBSITE',
        `Deal ID: ${result.deal ? result.deal.id : 'N/A'}${from ? `, Sayt: ${from}` : ''}`, null, null, req.ip || '');
    } catch (_) {}
    return ok();
  } catch (error) {
    // Shu ariza allaqachon tushgan (qayta yuborish) — mijoz uchun bu muvaffaqiyat
    if (error.statusCode === 409) return ok();
    if (error.statusCode === 400) return reject(400, "Ism va telefon raqamingizni kiriting", error.message);
    console.error('[Sayt formasi] Lead saqlashda xato:', error.message);
    siteForm.recordReject(site.tenantId, { reason: 'server xatosi: ' + error.message, fields: Object.keys(body), contentType: req.get('content-type'), from });
    return fail(500, "Arizani hozir qabul qilib bo'lmadi. Iltimos, birozdan so'ng qayta urinib ko'ring yoki qo'ng'iroq qiling.");
  }
});

// ==========================================
// TO'G'RIDAN-TO'G'RI META (FACEBOOK/INSTAGRAM) INTEGRATSIYASI
// ==========================================

// 1-QADAM: Meta Webhook tasdiqlash (Verification)
// :token — bu qaysi tashkilotning Meta App'i ekanini bildiradi (URL'ning
// o'zi). Tasdiqlash bosqichida DB'ga murojaat shart emas — Meta shunchaki
// shu manzilni siz nazorat qilishingizni tekshiradi.
router.get('/:token?', (req, res) => {
  const verify_token = process.env.VERIFY_TOKEN || process.env.WEBHOOK_VERIFY_TOKEN;

  // SECURITY: Hardcoded fallback olib tashlandi — env var majburiy
  if (!verify_token) {
    console.error('[Meta Webhook] VERIFY_TOKEN yoki WEBHOOK_VERIFY_TOKEN muhit o\'zgaruvchisi sozlanmagan.');
    return res.status(500).send('Webhook verification token is not configured.');
  }

  const mode = req.query['hub.mode'] || (req.query.hub && req.query.hub.mode);
  const token = req.query['hub.verify_token'] || (req.query.hub && req.query.hub.verify_token);
  const challenge = req.query['hub.challenge'] || (req.query.hub && req.query.hub.challenge);

  if (mode && token) {
    if (mode === 'subscribe' && token === verify_token) {
      console.log('META WEBHOOK VERIFIED!');
      // Meta faqat toza matn challenge kutadi — text/plain va xavfsiz belgilar
      // (aks holda reflected XSS: hub.challenge=<script>...)
      if (typeof challenge !== 'string' || !/^[A-Za-z0-9_.-]{1,256}$/.test(challenge)) return res.sendStatus(400);
      res.status(200).type('text/plain').send(challenge);
    } else {
      res.sendStatus(403);
    }
  } else {
    res.status(400).send('Bad Request');
  }
});

// 2-QADAM: Meta'dan Lead qabul qilish (POST)
// Xavfsizlik qatlamlari: IP Whitelist → Rate Limit → Signature Verification
// SECURITY: ilgari bu marshrut noto'g'ri yoki mavjud bo'lmagan :token
// bilan kelsa ham, Prisma/JS standart qiymati orqali doim tenant 1'ga
// (platforma egasining o'z tashkiloti) tushib qolar edi — ya'ni boshqa
// tashkilotning noto'g'ri sozlangan Meta App'i platforma egasining
// hisobiga soxta/begona lead oqizib qo'yishi mumkin edi. Endi boshqa
// integratsiyalar (Instagram/Telegram/Yuboraman/1C) bilan bir xil qat'iy
// qoida: token tashkilotga mos kelmasa, so'rov hech qanday tashkilotga
// yozilmasdan e'tiborsiz qoldiriladi (Meta'ga baribir 200 OK qaytariladi,
// chunki javob token tekshiruvidan oldin allaqachon yuborilgan).
router.post('/:token?', webhookIPWhitelist, rateLimiter(100, 60000), verifyWebhookToken, async (req, res) => {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`[Webhook POST] So'rov keldi! Vaqt: ${new Date().toISOString()}`);
  console.log(`[Webhook POST] Body object: ${req.body?.object}, entry soni: ${req.body?.entry?.length || 0}`);
  console.log(`[Webhook POST] Headers: content-type=${req.headers['content-type']}, x-hub-signature=${req.headers['x-hub-signature-256'] ? 'MAVJUD' : 'YO\'Q'}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Meta'ga bloklanib qolmaslik uchun darhol 200 OK qaytaramiz
  res.status(200).send('EVENT_RECEIVED');

  try {
    // Audit log: webhook kelishi
    const firstEntry = req.body?.entry?.[0];
    const firstChange = firstEntry?.changes?.[0];
    logAudit(
      'WEBHOOK_RECEIVED',
      `page_id: ${firstEntry?.id || 'unknown'}, leadgen_id: ${firstChange?.value?.leadgen_id || 'unknown'}`,
      null, null,
      req.ip || ''
    );

    const broadcast = req.app.get('broadcast');
    const tenant = await resolveTenantByWebhookToken(req.params.token);
    if (!tenant) {
      console.warn('[Meta Webhook] Noma\'lum yoki yo\'q token — so\'rov hech qanday tashkilotga tegishli emas, e\'tiborsiz qoldirildi.');
      return;
    }
    await leadService.handleMetaWebhook(req.body, broadcast, tenant.id);
  } catch (error) {
    console.error('[Meta Webhook Router Error] Asinxron ishga tushirishda xato:', error);
  }
});

// ==========================================
// TELEGRAM BOT WEBHOOK INTEGRATION
// ==========================================

/**
 * Kelgan xabar matnidan lead ma'lumotlarini ajratib olish (parsing).
 * Ism, telefon va mahsulot nomlarini regex va line-by-line moslashuvchan usulda topadi.
 */
/**
 * O'zbekiston telefon raqamini normalizatsiya qiladi.
 * Barcha bo'shliq, tire, qavs va nuqtalarni olib tashlaydi va standard formatga keltiradi (+998XXXXXXXXX).
 * @param {string} raw - Xom telefon raqami
 * @returns {string|null} Normalizatsiya qilingan raqam yoki null
 */
/**
 * Matndan haqiqiy shahar nomini ajratadi.
 * Narx qiziqtirgan yoki boshqa savollarni shahar deb hisoblamaydi.
 */
function extractCity(value) {
  if (!value) return null;
  const val = value.trim().toLowerCase();
  
  // Shahar bo'lmagan kalit so'zlar (savollar, narx, yetkazib berish va h.k. - lotin va kirill alifbosida)
  const nonCityKeywords = [
    'narx', 'qancha', 'nech', 'pul', 'skidka', 'aksiya', 'salom', 'assalom', 
    'kurs', 'buyurtma', 'dostavka', 'yetkaz', 'ok', 'xo‘p', 'xop', 'ha ', 'yoq', 'yo‘q',
    'нарх', 'канча', 'қанча', 'неч', 'пул', 'скидка', 'акция', 'салом', 'ассалом',
    'курс', 'буюртма', 'доставка', 'етказиб', 'етказиш', 'ҳа', 'йўқ'
  ];
  
  // Agar juda uzun bo'lsa yoki savol belgisi bo'lsa yoki shahar bo'lmagan kalit so'zlar qatnashsa, saqlamaymiz
  if (value.length > 30 || val.includes('?') || nonCityKeywords.some(kw => val.includes(kw))) {
    return null;
  }
  
  return value.trim();
}

/**
 * Kelgan xabar matnidan lead ma'lumotlarini ajratib olish (parsing).
 * Yuboraman.Uz va har qanday boshqa telegram bot/kanal xabarlarini to'liq universal, fuzzy va professional tarzda parse qiladi.
 */
function parseTelegramMessage(text) {
  if (!text) {
    return { name: null, phone: null, product: null, city: null, notes: null, isYuboramanFormat: false };
  }

  const textTrimmed = text.trim();
  const isYuboraman = textTrimmed.includes("📝 Ma'lumotlar:") || textTrimmed.includes("Telegram uchun tayyor") || textTrimmed.includes("📄 Nomi:");

  // Emojilar va boshqa markerlarni tozalab qatorlarga ajratamiz
  const lines = textTrimmed.split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);

  const details = {};
  let keyValFound = false;

  for (const line of lines) {
    // Qatorni boshidagi ro'yxat tartib raqamlari yoki emojilardan tozalaymiz
    const cleanLine = line.replace(/^[\s\d.*•●○▪▪-]+\.?\s*/, '')
                          .replace(/^[^\w\sа-яА-ЯўўқҳғўЎҚҲҒ:=-]+/u, '')
                          .trim();

    const match = cleanLine.match(/^([^:=-]+)[:=-]\s*(.+)$/);
    if (match) {
      const key = match[1].trim().toLowerCase();
      const val = match[2].trim();
      if (key && val) {
        details[key] = val;
        keyValFound = true;
      }
    }
  }

  let name = null;
  let phone = null;
  let phone2 = null;
  let product = null;
  let city = null;

  // Agar kalit-qiymat tuzilishi topilgan bo'lsa, fuzzy qidiruv orqali maydonlarni ajratamiz
  if (keyValFound) {
    name = leadService.findFuzzyValue(details, ['full_name', 'first_name', 'name', 'ism', 'user', 'client', 'mijoz', 'fio', 'f.i.o', 'buyurtmachi', 'customer', 'username'], ['campaign', 'product', 'form', 'ad', 'source', 'page', 'site', 'id']);
    const phones = leadService.extractAllPhones(details);
    phone = phones.phone;
    phone2 = phones.phone2;
    product = leadService.findFuzzyValue(details, ['product_name', 'product', 'mahsulot', 'tovar', 'kurs', 'tarif', 'buyurtma', 'nomi', 'campaign_name', 'campaign', 'forma_nomi', 'form_name', 'form_id']);
    city = leadService.findFuzzyValue(details, ['city', 'shahar', 'manzil', 'hudud', 'address', 'viloyat', 'rayon', 'qayerga', 'location'], ['campaign', 'product', 'form', 'ad', 'id']);
  }

  // Raqamlar uchun fallback: matn ichidan telefon raqami formatiga mos keladigan qiymatlarni qidiramiz
  if (!phone) {
    const phonesFromText = leadService.extractAllPhones({ text });
    phone = phonesFromText.phone;
    phone2 = phonesFromText.phone2;
  }

  // Ism uchun fallback: telefon raqami yoki mahsulot so'zlari ishtirok etmagan normal uzunlikdagi qatorni ism deb olamiz
  if (!name) {
    for (const line of lines) {
      const cleanLine = line.replace(/^[\s\d.*•●○▪▪-]+\.?\s*/, '').trim();
      const hasLongDigits = /\d{6,}/.test(cleanLine);
      const isHeaderOrFooter = cleanLine.includes("Ma'lumotlar") || cleanLine.includes("tayyor") || cleanLine.startsWith("📄") || cleanLine.startsWith("ℹ️") || cleanLine.startsWith("📅");
      const hasProductIndicator = cleanLine.toLowerCase().includes("mahsulot") || cleanLine.toLowerCase().includes("product") || cleanLine.toLowerCase().includes("buyurtma");
      
      if (!hasLongDigits && !isHeaderOrFooter && !hasProductIndicator && cleanLine.length > 2 && cleanLine.length < 50) {
        name = cleanLine;
        break;
      }
    }
  }

  // Mahsulot uchun fallback:
  if (!product) {
    for (const line of lines) {
      const cleanLine = line.replace(/^[\s\d.*•●○▪▪-]+\.?\s*/, '').trim();
      const isHeaderOrFooter = cleanLine.includes("Ma'lumotlar") || cleanLine.includes("tayyor") || cleanLine.startsWith("ℹ️") || cleanLine.startsWith("📅");
      if (isHeaderOrFooter || cleanLine === name || cleanLine === phone) continue;
      
      if (cleanLine.toLowerCase().includes("mahsulot") || cleanLine.toLowerCase().includes("product") || cleanLine.toLowerCase().includes("tovar") || cleanLine.toLowerCase().includes("nomi:")) {
        product = cleanLine.replace(/^[^:]+:\s*/, '').trim();
        break;
      }
    }
  }


  // Default qiymatlar
  if (!name || name === "Noma'lum") name = "Noma'lum Mijoz";
  if (!product) product = isYuboraman ? "Yuboraman Lead" : "Telegram Lead";
  
  // Mahsulot nomini tozalash (rek 2 | 2.07 | Oyoq massajor (2) -> Oyoq massajor (2))
  function cleanProductName(pName) {
    if (!pName) return pName;
    const parts = pName.split('|').map(p => p.trim());
    if (parts.length > 1) {
      if (/^rek\s*\d+/i.test(parts[0]) && parts.length >= 3) {
        return parts[2];
      }
      return parts[0];
    }
    return pName;
  }
  product = cleanProductName(product);
  
  if (city) {
    city = extractCity(city);
  }

  // Izohdan (notes) operatorga kerak bo'lmagan texnik va takroriy maydonlarni tozalaymiz
  const isTechnicalField = (key) => {
    const k = key.toLowerCase().replace(/[\s_-]/g, '');
    
    // 1. Aniq mosliklar (exact matches)
    const exactTechKeys = [
      'id', 'leadid', 'formid', 'adid', 'adsetid', 'adsetname', 'platform',
      'source', 'sourceval', 'sourcetype', 'manba', 'sana', 'formname', 'formanomi',
      'fullname', 'firstname', 'lastname', 'name', 'ism', 'ismingiz',
      'phonenumber', 'phone', 'telefon', 'tel', 'raqam', 'nomer', 'number', 'aloqa', 'contact',
      'campaignname', 'campaign', 'pagename', 'page', 'sahifa', 'sahifanomi',
      'yashashmanzilingiz', 'yashashmanzili', 'yashashmanzil', 'manzil', 'manzilingiz', 'manzili', 'shahar', 'viloyat', 'address', 'city', 'region'
    ];
    if (exactTechKeys.includes(k)) return true;
    
    // 2. Maxsus tarkibiy kalitlar (compound keys)
    const compoundTechKeys = ['formid', 'leadid', 'adid', 'adset', 'platform', 'campaign', 'pagename', 'sourcetype', 'yashash', 'manzil', 'shahar', 'viloyat', 'address', 'city'];
    if (compoundTechKeys.some(tk => k.includes(tk))) return true;

    // 3. Telefon, ism va manzil maydonlarini tarkibiy tekshirish
    const cleanWordList = key.toLowerCase().split(/[\s_()\-?]+/);
    const techWords = [
      'phone', 'telefon', 'tel', 'raqam', 'nomer', 'number', 'contact',
      'name', 'ism', 'fullname', 'firstname', 'lastname',
      'manzil', 'shahar', 'viloyat', 'address', 'city', 'region', 'yashash'
    ];
    if (cleanWordList.some(w => techWords.includes(w))) return true;

    return false;
  };

  // Izoh (Notes) shakllantirish
  let notes = "";
  if (isYuboraman) {
    const nomiLine = lines.find(l => l.includes("Nomi:"));
    const manbaLine = lines.find(l => l.includes("Manba:"));
    const sanaLine = lines.find(l => l.includes("Sana:"));
    
    const notesArray = [];
    if (nomiLine) notesArray.push(nomiLine.trim());
    if (manbaLine) notesArray.push(manbaLine.trim());
    if (sanaLine) notesArray.push(sanaLine.trim());
    notesArray.push("--- Tafsilotlar ---");
    for (const [key, val] of Object.entries(details)) {
      if (!isTechnicalField(key) && val !== undefined && val !== null && String(val).trim() !== '') {
        notesArray.push(`${key}: ${val}`);
      }
    }
    notes = notesArray.join('\n');
  } else {
    notes = `Integratsiya usuli: telegram\nOriginal Xabar:\n${text}`;
  }

  return {
    name,
    phone: phone || "Noma'lum",
    phone2: phone2 || null,
    product,
    city: city || null,
    notes,
    source: details['manba'] || details['source'] || "telegram",
    isYuboramanFormat: isYuboraman
  };
}

// Telegram Secret Token verification middleware — endi shu bilan bir vaqtda
// qaysi tashkilotning boti ekanini ham aniqlaydi (URL'dagi :token orqali,
// Telegram setWebhook chaqirilganda shu to'liq manzil ro'yxatdan o'tkaziladi).
async function verifyTelegramSecret(req, res, next) {
  const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
  const paramToken = req.params.token || req.query.token;

  const tenant = await resolveTenantByWebhookToken(paramToken);
  if (tenant) {
    req.tenantId = tenant.id;
    return next();
  }

  // Legacy: bitta-tashkilotli o'rnatish (tenant 1), global sir orqali
  const expectedToken = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expectedToken) {
    console.warn('[Telegram Webhook] Noma\'lum token va TELEGRAM_WEBHOOK_SECRET ham sozlanmagan — so\'rov rad etildi.');
    return res.status(401).json({ error: 'Unauthorized: unknown webhook token.' });
  }
  if (headerSecret !== expectedToken) {
    console.error(`[Telegram Webhook] Xavfsizlik xatosi: Token mos kelmadi.`);
    return res.status(401).json({ error: 'Unauthorized: Secret token mismatch.' });
  }
  req.tenantId = 1;
  next();
}

// POST /api/webhook/telegram/:token - Telegram Bot API lead qabul qiluvchi route.
// BotFather orqali sozlangan bot shu manzilga xabar keladi (standart Telegram
// Bot API Update obyekti). Faqat matnli xabarlarni lead sifatida qayta ishlaymiz —
// boshqa update turlari (edited_message, callback_query va h.k.) e'tiborsiz qoldiriladi.
router.post('/telegram/:token?', requireModule('telegram'), verifyTelegramSecret, async (req, res) => {
  try {
    const text = req.body?.message?.text || req.body?.text || null;
    if (!text) {
      return res.status(200).json({ success: true, message: 'Ignored: no text content' });
    }

    const broadcast = req.app.get('broadcast');
    const parsed = parseTelegramMessage(text);

    if (!parsed.phone || parsed.phone === "Noma'lum") {
      console.log('[Telegram Webhook] Telefon raqami topilmadi, lead sifatida saqlanmadi.');
      return res.status(200).json({ success: true, message: 'Ignored: no phone number found in message' });
    }

    const result = await leadService.handleUniversalLead('telegram', parsed, broadcast, req.tenantId);

    // Dublikat (bitta mijoz = bitta kartochka): mavjud kartochkaga yozildi.
    // 200 qaytaramiz — 409 da ba'zi provayderlar so'rovni qayta-qayta yuboradi.
    if (result.duplicate) {
      try { logAudit('LEAD_DUPLICATE_TELEGRAM', `Deal ID: ${result.deal.id}${result.retry ? ' (texnik qayta yuborish)' : ''}`, null, null, req.ip || ''); } catch (_) {}
      return res.status(200).json({
        success: true,
        status: 'duplicate',
        message: result.retry ? 'Lead allaqachon qabul qilingan' : 'Dublikat lead — mavjud kartochkaga yozildi',
        dealId: result.deal.id,
        clientId: result.client.id
      });
    }

    if (result.isTest) {
      return res.status(200).json({ success: true, message: 'Test lead processed successfully (dry run)', isTest: true });
    }

    try {
      logAudit(
        'LEAD_RECEIVED_TELEGRAM',
        `Client ID: ${result.client.id}, Deal ID: ${result.deal ? result.deal.id : 'N/A'}`,
        null, null,
        req.ip || ''
      );
    } catch (auditErr) {
      console.warn('[Telegram Webhook Warn] Audit log yozishda xato:', auditErr.message);
    }

    return res.status(201).json({
      message: result.deal ? 'Lead muvaffaqiyatli qabul qilindi va sdelkaga aylantirildi' : 'Lead (raqamsiz) faqat mijoz sifatida yaratildi',
      dealId: result.deal ? result.deal.id : null,
      clientId: result.client.id
    });
  } catch (error) {
    console.error('[Telegram Webhook POST Error]', error.message);
    const status = error.statusCode || 500;
    if (status === 409) {
      return res.status(409).json({ error: error.message, status: 'duplicate' });
    }
    if (status >= 500) {
      return sendServerError(res, error);
    }
    return res.status(status).json({ error: error.message || 'Internal Server Error' });
  }
});

module.exports = router;

