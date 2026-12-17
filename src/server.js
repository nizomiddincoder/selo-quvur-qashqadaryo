// MUST run before anything else touches Date: all business dates/times in
// this app (task due dates/times, deadlines, deal timestamps) are entered
// and read by staff in Tashkent. Node/Railway containers default to UTC,
// so every server-side `.setHours()`/`.getHours()`/local-time computation
// (notifications.js, dashboard.js manager stats, deals.js auto-tasks,
// pushService.js reminders) was silently running 5 hours off from what
// operators actually meant — e.g. a "10:00" callback reminder was firing
// at 15:00 Tashkent time instead, which is why "bugun soat X da kel"
// tasks/reminders looked broken. Pinning the process timezone here fixes
// every such computation at once, everywhere in the codebase.
process.env.TZ = 'Asia/Tashkent';

// Verify the runtime's ICU data actually knows this zone — Node silently
// falls back to UTC for an unrecognized TZ value instead of throwing, which
// would make this whole fix a silent no-op. Fail loudly instead so a broken
// deploy environment is obvious in the logs immediately.
{
  const offsetMinutes = -new Date().getTimezoneOffset();
  if (offsetMinutes !== 300) {
    console.error(
      `[⚠ TIMEZONE] Kutilgan UTC+5 (Asia/Tashkent) o'rniga UTC${offsetMinutes >= 0 ? '+' : ''}${offsetMinutes / 60} aniqlandi. ` +
      'Node runtime to\'liq ICU ma\'lumotlariga ega emas bo\'lishi mumkin — vazifa/eslatma vaqtlari noto\'g\'ri hisoblanadi!'
    );
  } else {
    console.log(`[Timezone] Server soati: Asia/Tashkent (UTC+5) — ${new Date().toString()}`);
  }
}

const express = require('express');
const dotenv = require('dotenv');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const crypto = require('crypto');
const hpp = require('hpp');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const http = require('http');
const { WebSocketServer } = require('ws');

dotenv.config();
const prisma = require("./config/database");

// SECURITY: TLS sertifikat tekshiruvini o'chirish faqat development rejimda ruxsat
// Production'da bu parametr e'tiborga olinmaydi — MITM hujumlarining oldini olish uchun
if (process.env.ALLOW_INSECURE_TLS === 'true' && process.env.NODE_ENV !== 'production') {
  console.warn('[⚠ SECURITY] TLS sertifikat tekshiruvi o\'chirildi (faqat development uchun)');
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
} else if (process.env.ALLOW_INSECURE_TLS === 'true' && process.env.NODE_ENV === 'production') {
  console.error('[⛔ SECURITY] ALLOW_INSECURE_TLS production rejimda ruxsat etilmaydi — e\'tiborga olinmadi.');
}

const app = express();

// SECURITY: webhook URL'laridagi tokenlar (va boshqa uzun maxfiy yo'l
// bo'laklari) loglarga ochiq yozilmasin — Railway loglari uchinchi tomon.
// SECURITY: sessiyaning MUTLAQ muddati (faollikdan qat'iy nazar). Cookie
// muddati har so'rovda uzayadi (rolling) — mutlaq chegara bo'lmasa, ochiq
// qolgan brauzer cheksiz kirib turardi. Standart 12 soat.
const SESSION_ABSOLUTE_MS = (Number(process.env.SESSION_ABSOLUTE_HOURS) || 12) * 3600 * 1000;
function sessionTooOld(req) {
  if (!req.session) return false;
  if (!req.session.loginAt) { req.session.loginAt = Date.now(); return false; }
  return Date.now() - req.session.loginAt > SESSION_ABSOLUTE_MS;
}

function cspHost(req) {
  return String(req.headers.host || 'localhost').replace(/[^a-z0-9.:-]/gi, '');
}

function redactPath(p) {
  return String(p || '').replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, '/[REDACTED]');
}

// Cache-busting query param for static CSS/JS, appended in header/footer
// layouts (?v=<this>). Static assets are served with a 1-day browser cache
// (see express.static below) — without this, a CSS/JS fix deployed to
// production would not reach anyone who already has the old file cached,
// for up to 24h, with no way to tell the difference from the fix simply
// not having worked.
app.locals.assetVersion = Date.now();
// Yordam (support) kontaktlari — har o'rnatma o'ziniki (SUPPORT_EMAIL,
// SUPPORT_TELEGRAM); berilmasa LEGAL_CONTACT_EMAIL, u ham bo'lmasa Selo jamoasi
// (ilgari shaxsiy email/telegram shablonlarga qattiq yozilgan edi — audit S-07).
app.locals.supportEmail = process.env.SUPPORT_EMAIL || process.env.LEGAL_CONTACT_EMAIL || 'muhammedaminov169@gmail.com';
app.locals.supportTelegram = process.env.SUPPORT_TELEGRAM || 'https://t.me/useraminov';

app.use(compression());

// ── SECURITY: Har request uchun CSP nonce generatsiya ──
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});

// ── SECURITY HEADERS (Helmet) ──
// SECURITY: CSP ilgari butunlay o'chirilgan edi ("contentPolicy: false"),
// ya'ni brauzerda hech qanday resurs-kelib-chiqishi cheklovi yo'q edi —
// agar kimdir (masalan Instagram/Telegram xabar matni orqali) xom
// "<script src='https://attacker.evil/x.js'>" kiritishga erisha olsa,
// brauzer uni to'siqsiz yuklab bajarardi. EJS shablonlarida yuzlab
// onclick="..." atributi va inline <style> borligi sababli script-src va
// style-src'da 'unsafe-inline' saqlanishi shart (aks holda butun UI
// ishlamay qoladi) — bu CSP'ning XSS'dan to'liq himoya qila olmasligini
// bildiradi, lekin boshqa muhim hujum yuzalarini yopadi: tashqi domendan
// skript yuklash (masalan XSS orqali kiritilgan <script src=...>),
// object/embed orqali plugin ishga tushirish, ruxsatsiz domenga forma
// yuborish va boshqa saytni iframe ichiga olish (clickjacking — bu
// frameguard bilan ham qoplangan, lekin frame-ancestors zamonaviy
// ekvivalenti).
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      // 'unsafe-inline' shart: shablonlarda yuzlab onclick="..." va
      // <script> (nonce'siz) bor. 'unsafe-eval' kerak emas — kod bazasida
      // eval()/new Function() ishlatilmaydi.
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'data:', 'blob:', 'https:'],
      // Brauzer faqat o'z serverimiz bilan gaplashadi (fetch + WebSocket).
      // Ilgari `https: wss: ws:` edi — XSS bo'lsa ma'lumotni istalgan saytga
      // yuborish mumkin edi. Host so'rovdan olinadi (Railway domeni har xil).
      connectSrc: ["'self'", (req) => `wss://${cspHost(req)}`, (req) => `ws://${cspHost(req)}`],
      // Wazzup24 "asl chat oynasi" iframe orqali ko'rsatiladi (telegram/instagram
      // bo'limlarida) — shu domen frame-src'da ochiq qoldiriladi.
      frameSrc: ["'self'", 'https://*.wazzup24.com'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      // Faqat production'da: lokal/LAN http deploylarda resurslar buzilmasin
      ...(process.env.NODE_ENV === 'production' ? { upgradeInsecureRequests: [] } : {})
    }
  },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  frameguard: { action: 'deny' },
  noSniff: true,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  permittedCrossDomainPolicies: { permittedPolicies: 'none' },
  crossOriginEmbedderPolicy: false
}));

// ── SECURITY: HTTP Parameter Pollution himoyasi ──

// ── CORS — FAQAT ruxsat etilgan domenlar (WHITELIST) ──
const ALLOWED_ORIGINS = [
  'https://selo.uz',
  'https://www.selo.uz',
  'https://selo.up.railway.app',
  ...(process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',').map(s => s.trim()) : []),
  ...(process.env.NODE_ENV !== 'production' ? ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3000', 'http://127.0.0.1:3001'] : [])
];

const ALLOWED_ORIGIN_SET = new Set(ALLOWED_ORIGINS.map(o => o.replace(/\/+$/, '')));

// SECURITY/CORRECTNESS: bu whitelist qattiq yozilgan domenlarga (masalan
// "selo.up.railway.app" — haqiqiy emas, faqat namunaviy) tayangan edi.
// Railway har bir deploy/servis uchun o'zining tasodifiy domenini beradi
// (masalan "web-production-e7ff.up.railway.app"), shuning uchun ilova
// hech qachon o'zining haqiqiy domeni bilan mos kelmasdi — natijada ilova
// O'ZINING frontend'idan kelgan (bir xil domen, ya'ni "same-origin")
// so'rovlarini ham CORS xatosi bilan rad etardi (login butunlay ishlamasdi).
// Endi so'rov Origin'i so'ralayotgan serverning o'z hostiga teng bo'lsa,
// qaysi domen bo'lishidan qat'iy nazar avtomatik ruxsat beriladi — bu
// haqiqiy xavfsizlikni pasaytirmaydi (ilova o'ziga-o'zi so'rov yuboryapti),
// faqat chinakam boshqa-domenli (cross-origin) so'rovlar hamon whitelist
// orqali tekshiriladi.
app.use((req, res, next) => {
  // Sayt formasi har qanday saytdan keladi — o'z CORS'i bor (routes/webhook.js)
  if (req.path.startsWith('/api/webhook/site/') || req.path.startsWith('/api/webhooks/site/')) return next();
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true); // server-to-server yoki bir xil-origin ba'zi brauzerlarda Origin yubormaydi
      let originHost = null;
      try { originHost = new URL(origin).host; } catch (_) { /* noto'g'ri origin */ }
      if (originHost && originHost === req.get('host')) return callback(null, true);
      // SECURITY: aniq moslik — startsWith() "https://selo.uz.evil.com" ni ham o'tkazardi
      if (ALLOWED_ORIGIN_SET.has(origin)) return callback(null, true);
      console.warn(`[CORS] ⛔ Ruxsatsiz domen bloklandi: ${String(origin).slice(0, 120)}`);
      // Xato emas, shunchaki CORS sarlavhalarisiz javob — brauzer o'zi bloklaydi
      // (ilgari 500 + error_logs'ga yozuv qaytarardi: log flooding).
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Requested-With'],
    maxAge: 86400 // 24 soat preflight cache
  })(req, res, next);
});

// ── SECURITY: Request body size limiti ──
// SECURITY: so'rov tanasi hajmi — odatda 1 MB (login, CRUD). Faqat fayl
// (base64) yuklovchi va import marshrutlariga kattaroq chegara: ilgari
// HAMMA marshrut, jumladan autentifikatsiyasiz /api/auth/login ham 5 MB
// qabul qilardi (xotira/CPU bilan DoS).
const LARGE_BODY_PATHS = /^\/api\/(kanban\/tasks\/\d+\/attachments|instagram\/upload-base64|telegram\/upload-base64|auth\/profile|webhook|webhooks|1c)(\/|$)/;
const keepRawBody = (req, res, buf) => { req.rawBody = buf; };
const jsonSmall = express.json({ limit: '1mb', verify: keepRawBody });
const jsonLarge = express.json({ limit: '15mb', verify: keepRawBody });
app.use((req, res, next) => (LARGE_BODY_PATHS.test(req.path) ? jsonLarge : jsonSmall)(req, res, next));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
// HTTP Parameter Pollution himoyasi — body parser'lardan KEYIN (aks holda
// faqat query'ga ta'sir qilardi, body'dagi takroriy parametrlar o'tardi).
app.use(hpp());

// Railway reverse proxy ortida ishlaydi — cookie va IP to'g'ri ishlashi uchun
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ── SECURITY: sirlarni tekshirish ──
// Production'da SESSION_SECRET va JWT_SECRET kamida 32 belgi bo'lishi SHART —
// aks holda server ishga tushmaydi (ilgari faqat ogohlantirish chiqib,
// tasodifiy zaxira kalit bilan davom etardi: har restartda hamma chiqib
// ketardi, ikki nusxa bir-birining sessiyasini tanimasdi).
// Mavjud o'rnatishlar yangilanganda deploy sinmasligi uchun: sir UMUMAN
// yo'q bo'lsa — ishga tushmaydi; bor, lekin qisqa bo'lsa — ishlaydi, ammo
// har ishga tushishda baland ogohlantirish (almashtirish kerak, SECURITY.md).
for (const name of ['SESSION_SECRET', 'JWT_SECRET']) {
  const v = process.env[name];
  if (!v) {
    if (process.env.NODE_ENV === 'production') {
      console.error(`❌ ${name} sozlanmagan — production'da ishga tushirilmaydi.`);
      process.exit(1);
    }
    console.warn(`[⚠ SECURITY] ${name} sozlanmagan — vaqtinchalik tasodifiy kalit ishlatiladi (faqat lokal).`);
  } else if (v.length < 32) {
    console.error(`[⚠⚠ SECURITY] ${name} juda qisqa (${v.length} belgi, kamida 32 kerak) — tezda almashtiring!`);
  }
}
// Sessiya va WebSocket imzo tekshiruvi AYNAN bitta qiymatdan foydalanadi.
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(64).toString('hex');

let sessionConfig = {
  name: '__selo_sid', // SECURITY: default 'connect.sid' texnologiyani oshkor qiladi (fingerprinting)
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    // SECURITY: Default 8 soat (ish kuni). Uzun sessiya faqat ataylab sozlash orqali.
    maxAge: parseInt(process.env.SESSION_MAX_AGE_MS, 10) || 1000 * 60 * 60 * 8,
    path: '/'
  }
};

const isPostgres = process.env.DATABASE_URL && 
                   (process.env.DATABASE_URL.startsWith('postgres://') || process.env.DATABASE_URL.startsWith('postgresql://')) &&
                   process.env.SESSION_STORE !== 'memory';

if (isPostgres) {
  try {
    const pgSession = require('connect-pg-simple')(session);
    const { Pool } = require('pg');
    // SSL is required by managed hosts (Supabase/Railway) but most
    // self-hosted/local Postgres installs (including a customer's own VPS)
    // don't have it enabled at all — forcing it unconditionally made every
    // session read/write fail with "The server does not support SSL
    // connections", which silently breaks login (session never persists,
    // producing an infinite /login <-> / redirect loop) without any clear
    // error surfaced to the user. Set DATABASE_SSL=false to disable it.
    const sessionPool = new Pool({
      connectionString: process.env.DATABASE_URL || process.env.DIRECT_URL,
      // SECURITY: production'da CA sertifikat tekshiruvini yoqish tavsiya etiladi.
      // Managed Postgres (Supabase/Railway) uchun rejectUnauthorized: false
      // qabul qilsa bo'ladi chunki SSL terminatsiyasi hosting platformasi tomonida.
      ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: process.env.DATABASE_SSL_STRICT === 'true' },
      max: 2, // Limit concurrent connections to avoid exhausting database pool
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    });
    sessionPool.on('error', (err) => {
      console.error('[Session Pool] Kutilmagan xato:', err.message);
    });
    sessionConfig.store = new pgSession({
      pool: sessionPool,
      tableName: 'session',
      createTableIfMissing: true
    });
    console.log('✅ PostgreSQL session store active');
  } catch (e) {
    console.error('⚠️ PostgreSQL session store error, falling back to MemoryStore:', e.message);
    // Production'da MemoryStore — har restartda hamma chiqib ketadi va xotira
    // cheksiz o'sadi. Jim davom etish o'rniga ishga tushmaymiz.
    if (process.env.NODE_ENV === 'production') {
      console.error('❌ Production\'da sessiya store\'siz ishga tushirilmaydi.');
      process.exit(1);
    }
  }
} else {
  console.log('ℹ️ Local SQLite active, using MemoryStore for sessions');
}
// Store doim aniq obyekt bo'lsin — WebSocket autentifikatsiyasi sessiyani
// shu store orqali tekshiradi (ilgari store yo'q bo'lsa har kim o'tardi).
if (!sessionConfig.store) sessionConfig.store = new session.MemoryStore();

app.use(session(sessionConfig));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../views'));

// SENIOR-GRADE FAVICON FIX: Explicit no-cache handler to instantly replace old cached "D" favicon
app.get(['/favicon.ico', '/favicon.png'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const targetFile = req.path.endsWith('.ico') ? 'favicon.ico' : 'img/logo-icon.png';
  res.sendFile(path.join(__dirname, '../public', targetFile));
});

// Service worker faylini brauzer keshlab qolmasin — aks holda yangi
// versiya chiqqanda eski sw.js bir kungacha ishlab turadi.
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
  res.setHeader('Service-Worker-Allowed', '/');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, '../public', 'sw.js'));
});

// SECURITY: /uploads ichidagi brauzer "bajara oladigan" fayllar (html/svg/js)
// hech qachon sahifa sifatida ochilmasin — faqat yuklab olinsin (stored-XSS).
// Teskari mantiq: rasm/audio/video/PDF bo'lmagan HAMMA narsa yuklab olinadi.
const INLINE_UPLOAD_EXTS = /\.(jpe?g|png|gif|webp|mp3|ogg|mp4|pdf)$/i;

// Vazifa ilovalari — faqat ichki: login + shu fayl o'z kompaniyasining
// vazifasiga tegishli bo'lishi shart. (Chat fayllari esa Wazzup/Meta
// tomonidan yuklab olinishi kerak — ular UUID nomli "maxfiy havola".)
app.use('/uploads/tasks', async (req, res, next) => {
  try {
    const user = req.session && req.session.user;
    if (!user || !req.session.userId) return res.status(401).send('Unauthorized');
    const fileUrl = '/uploads/tasks/' + path.basename(decodeURIComponent(req.path));
    const att = await prisma.taskAttachment.findFirst({
      where: { fileUrl, task: { tenantId: user.tenantId } },
      select: { id: true }
    });
    if (!att) return res.status(404).send('Not found');
    next();
  } catch (e) { next(e); }
});

app.use('/uploads', express.static(require('./config/persistentDir').UPLOADS_DIR, {
  maxAge: '1d',
  etag: true,
  dotfiles: 'deny',
  index: false,
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=86400');
    if (!INLINE_UPLOAD_EXTS.test(filePath)) {
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Type', 'application/octet-stream');
    }
  }
}));
app.use(express.static(path.join(__dirname, '../public'), { maxAge: '1d', etag: true }));

const requestIdMiddleware = require('./middleware/requestId');
const { csrfProtection, csrfTemplateHelper } = require('./middleware/csrf');
const healthRouter = require('./routes/health');
const { initializeDatabase } = require('./startup/initDb');
const { startBackgroundJobs, stopBackgroundJobs } = require('./startup/backgroundJobs');

app.use(requestIdMiddleware);

// ── HEALTH & READINESS PROBES (Cloud & Container Orchestration) ──
app.use(healthRouter);

// So'rov logi — production'da o'chiq (har so'rovga bir qator log disk/IO'ni
// behuda yeydi, audit O-10); LOG_REQUESTS=1 bilan vaqtincha yoqiladi.
if (process.env.NODE_ENV !== 'production' || process.env.LOG_REQUESTS === '1') {
  app.use((req, res, next) => {
    const t0 = Date.now();
    res.on('finish', () => {
      console.log(`[${new Date().toISOString()}] [Req: ${req.id?.slice(0, 8)}] ${req.method} ${redactPath(req.path)} ${res.statusCode} ${Date.now() - t0}ms`);
    });
    next();
  });
}

// ── SECURITY MIDDLEWARE ──
const { rateLimiter } = require('./middleware/security');

app.use('/api', rateLimiter(600, 60000));    // API uchun global rate limit: 600 req/min

// ── TARIF (EDITION / PLAN) — qaysi modullar yoqilganini belgilaydi ──
// Tarif TENANT darajasida (Tenant.plan): avval korxona aniqlanadi
// (resolveTenant — sessiya yoki Bearer JWT bo'yicha), keyin hamma narsa
// shu korxonaning tarifiga qaraydi. src/config/edition.js dagi EDITION
// faqat zaxira (tarifi noma'lum tenant, fon vazifalari).
const edition = require('./config/edition');
const { requireModule } = edition;
const { resolveTenant } = require('./middleware/tenant');

app.use(resolveTenant);

// Shablonlar ham tarifni bilishi kerak (sidebar, tahlil, integratsiyalar).
app.use((req, res, next) => {
  const tenant = req.tenant;
  res.locals.edition = edition.planOf(tenant);
  res.locals.modules = edition.modulesFor(tenant);
  res.locals.editionLabel = edition.labelFor(tenant);
  res.locals.operatorDefaultActions = require('./config/permissions').OPERATOR_DEFAULT_ACTIONS;
  res.locals.hasModule = (name) => edition.hasModule(name, tenant);
  res.locals.hasIntegration = (name) => edition.hasIntegration(name, tenant);
  // Sinov muddati (banner, Sozlamalar → Tarif)
  res.locals.tenantPlan = edition.planInfo(tenant);
  // Sdelka tariflari ro'yxati (Selo 1/2/3, Individual) — kartochkadagi tanlov shu yerdan
  res.locals.dealTariffs = edition.hasModule('tariffs', tenant) ? require('./config/dealTariffs').TARIFFS : [];
  next();
});

// Asosiy (hisobot) valyutasi va Markaziy bank kursi — sahifalardagi pul
// formatlash uchun (window.SELO_FX, qarang: views/layouts/header.ejs).
// Faqat HTML sahifa so'rovida: API so'rovlariga qo'shimcha DB chaqiruvi yo'q.
app.use(async (req, res, next) => {
  res.locals.fx = null;
  res.locals.dealSignalsCfg = null;
  res.locals.companyBrand = null;
  res.locals.warehouseCfg = null;
  const tenantId = req.session && req.session.user && req.session.user.tenantId;
  if (!tenantId || req.method !== 'GET' || req.path.startsWith('/api')) return next();
  // Korxona brendi (nom + logo) — topbar/sidebar/<title> uchun. Sozlamalar → Kompaniya.
  try {
    const cs = await prisma.companySettings.findFirst({ where: { tenantId }, select: { companyName: true, logoUrl: true } });
    if (cs) res.locals.companyBrand = { name: cs.companyName || 'Selo CRM', logoUrl: cs.logoUrl || null };
  } catch (e) { /* brend bo'lmasa standart ko'rinish */ }
  // Ombor rejimi (rang/o'lcham/model/variantsiz, birlik) — sdelka formasi va
  // kartochkasi ham shu bo'yicha moslashadi (window.SELO_WH, header.ejs)
  if (edition.hasModule('warehouse')) {
    try { res.locals.warehouseCfg = await require('./services/warehouseVariants').getConfig(tenantId); } catch (e) { /* standart */ }
  }
  if (edition.hasModule('multiCurrency')) {
    try {
      res.locals.fx = (await require('./services/currency').context(tenantId)).publicInfo();
    } catch (e) { /* valyuta ma'lumoti bo'lmasa sahifa so'mda ko'rsatiladi */ }
  }
  // Lid taymeri chegaralari va "Ko'tarmadi" limiti (kartochkalar uchun)
  if (edition.hasModule('dealSignals')) {
    try { res.locals.dealSignalsCfg = await require('./services/dealSignals').getConfig(tenantId); } catch (e) { /* standart */ }
  }
  next();
});

// ── SECURITY: CSRF himoya va EJS shablon helper ──
app.use(csrfTemplateHelper);
app.use(csrfProtection);

// ── SINOV MUDDATI TUGAGAN DEMO: faqat o'qish rejimi (POST/PUT/PATCH/DELETE → 402) ──
// Barcha yo'llarda (faqat /api emas): /plans/api kabi sahifa ostidagi yozuvchi
// marshrutlar ham bor. GET/HEAD/OPTIONS va login/logout/register istisno.
app.use(require('./middleware/trial').trialReadOnly);

// ── API ROUTES ──
app.use('/api/auth',            require('./routes/auth'));
app.use('/api/dashboard',       require('./routes/dashboard'));
// Sdelka kartochkasidagi chat (Telegram/Instagram) — deals routeridan oldin
app.use('/api/deals',           require('./routes/dealChat'));
app.use('/api/deals',           require('./routes/deals'));
app.use('/api/nasiya',          requireModule('nasiya'), require('./routes/nasiya'));
app.use('/api/extra',           requireModule('extras'), require('./routes/extra'));
app.use('/api/clients',         require('./routes/clients'));
app.use('/api/companies',       require('./routes/companies'));
app.use('/api/expenses',        requireModule('expenses'), require('./routes/expenses'));
app.use('/api/quvur',           requireModule('quvur'), require('./routes/pipe'));        // quvur: ombor, ishlab chiqarish, tannarx, savdo
app.use('/api/history',         requireModule('history'), require('./routes/history'));
app.use('/api/tasks',           require('./routes/tasks'));
app.use('/api/kanban',          requireModule('trello'), require('./routes/kanban'));
app.use('/api/notifications',   require('./routes/notifications'));
app.use('/api/product-catalog', requireModule('warehouse'), require('./routes/productCatalog'));
app.use('/api/search',          require('./routes/search'));
app.use('/api/pipeline-stages', require('./routes/pipeline'));
app.use('/api/pipelines',       require('./routes/pipelines'));
app.use('/api/settings',        require('./routes/settings'));
// Tizim salomatligi: hisob to'g'ri chiqyaptimi, ma'lumotda buzilish
// bormi, oxirgi xatolar. Faqat admin uchun (marshrut ichida tekshiriladi).
app.use('/api/diagnostika',     require('./routes/diagnostika'));
app.use('/api/instagram',       requireModule('instagram'), require('./routes/instagram'));
app.use('/api/umnico',          requireModule('instagram'), require('./routes/umnico'));
app.use('/api/webhook',         require('./routes/webhook'));
app.use('/api/webhooks',        require('./routes/webhook'));
app.use('/api/1c',              requireModule('warehouse'), require('./routes/oneC'));
app.use('/api/ai',              requireModule('ai'), require('./routes/ai'));
app.use('/api/telegram',        requireModule('telegram'), require('./routes/telegram'));
app.use('/api/telegram',        requireModule('telegram'), require('./routes/telegramChat'));
app.use('/api/warehouse',       requireModule('warehouse'), require('./routes/warehouse'));
app.use('/api/marketing',       requireModule('dashboard'), require('./routes/marketing'));
app.use('/api/delivery',        requireModule('extras'), require('./routes/delivery'));
app.use('/api/export',          require('./routes/export'));
app.use('/api/activity',        require('./routes/activity'));
app.use('/api/telephony',       requireModule('telephony'), require('./routes/telephony'));
app.use('/api/push',            require('./routes/push'));
app.use('/api/settings/backups',require('./routes/backups'));
app.use('/api/tools',           requireModule('extras'), require('./routes/tools'));
app.use('/api/sms',             requireModule('sms'), require('./routes/sms'));
app.use('/api/attendance',      requireModule('attendance'), require('./routes/attendance'));

// ── PUBLIC LEGAL PAGES (no auth required — Meta App Review uchun) ──
app.use('/', require('./routes/legal'));

// ── PAGE ROUTES ──
async function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) return res.redirect('/login');
  if (sessionTooOld(req)) {
    req.session.destroy(() => {});
    res.clearCookie('__selo_sid');
    return res.redirect('/login?msg=' + encodeURIComponent('Sessiya muddati tugadi, qayta kiring.'));
  }
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.session.userId },
      select: { id: true, email: true, password: true, fullName: true, role: true, isActive: true, tenantId: true, isPlatformOwner: true, allowedSections: true, mustChangePassword: true, avatar: true }
    });

    if (!user || !user.isActive) {
      req.session.destroy(() => {});
      res.clearCookie('__selo_sid');
      return res.redirect('/login');
    }

    // Admin parolni tiklagan (reset-password.js) bo'lsa — foydalanuvchi
    // o'z parolini qo'ymaguncha faqat Sozlamalar (profil) sahifasi ochiladi.
    if (user.mustChangePassword && req.path !== '/settings') {
      return res.redirect('/settings?mustChange=1');
    }

    if (req.session.passwordHash && req.session.passwordHash !== user.password) {
      req.session.destroy(() => {});
      res.clearCookie('__selo_sid');
      return res.redirect('/login');
    }

    if (!user.isPlatformOwner) {
      const tenant = await prisma.tenant.findUnique({ where: { id: user.tenantId }, select: { status: true } });
      if (tenant && tenant.status === 'suspended') {
        req.session.destroy(() => {});
        res.clearCookie('__selo_sid');
        return res.redirect('/login?msg=' + encodeURIComponent("Demo muddati tugagan yoki hisobingiz to'xtatilgan."));
      }
    }

    req.session.passwordHash = user.password;
    req.session.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      tenantId: user.tenantId,
      isPlatformOwner: user.isPlatformOwner,
      allowedSections: user.allowedSections,
      // Avatar ham sessiyada — ilgari tanlanmas, topbar hech qachon rasmni ko'rsatmasdi (audit U-05)
      avatar: user.avatar || null
    };
    req.user = req.session.user;
    next();
  } catch (err) {
    // SECURITY: fail-closed. Ilgari baza ishlamay qolsa sessiyadagi eski
    // ma'lumot bilan o'tkazib yuborilardi — bloklangan yoki roli pasaytirilgan
    // xodim shu paytda kirishda davom etardi.
    console.warn('[requireAuth DB Connection Warning]', err.message);
    return res.status(503).send('Xizmat vaqtincha mavjud emas. Birozdan keyin qayta urinib ko\'ring.');
  }
}

const { requireRole, requireSection } = require('./middleware/auth');
const { getCompanySettings } = require('./routes/settings');

app.get('/', requireAuth, requireRole('admin', 'manager', 'operator'), (req, res) => res.render('dashboard/index', { user: req.session.user, activePage: 'dashboard' }));
app.get('/deals',    requireAuth, requireModule('deals'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('deals/index',    { user: req.session.user, activePage: 'deals' }));
app.get('/clients',  requireAuth, requireModule('clients'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('clients/index',  { user: req.session.user, activePage: 'clients' }));
app.get('/quvur', requireAuth, (req, res) => res.redirect('/quvur/savdo'));
app.get('/quvur/:tab', requireAuth, requireModule('quvur'), requireRole('admin'), (req, res) => {
  const TABS = ['savdo', 'ombor', 'kirim', 'ishlab', 'qarz', 'xarajat', 'hisobot', 'xodim', 'import', 'sozlama'];
  if (!TABS.includes(req.params.tab)) return res.redirect('/quvur/savdo');
  res.render('quvur/index', { user: req.session.user, activePage: 'quvur-' + req.params.tab, tab: req.params.tab });
});
app.get('/expenses', requireAuth, requireModule('expenses'), requireRole('admin', 'manager', 'operator'), requireSection('expenses'), (req, res) => res.render('expenses/index', { user: req.session.user, activePage: 'expenses' }));
// Tarix (yopilgan oylar) — moliyaviy yakun, faqat admin
app.get('/history',  requireAuth, requireModule('history'), requireRole('admin'), (req, res) => res.render('history/index', { user: req.session.user, activePage: 'history' }));
app.get('/kpi',      requireAuth, requireModule('kpi'), requireRole('admin', 'manager', 'operator'), requireSection('kpi'), (req, res) => res.render('kpi/index',      { user: req.session.user, activePage: 'kpi' }));
app.get('/salaries', requireAuth, requireModule('kpi'), (req, res) => res.redirect('/kpi'));
app.get('/salary-kpi', requireAuth, requireModule('kpi'), (req, res) => res.redirect('/kpi'));
app.get('/extra/drivers',  requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin', 'manager'), (req, res) => res.render('extra/index',  { user: req.session.user, activePage: 'extra-drivers', subPage: 'drivers' }));
app.get('/extra/branches', requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin', 'manager'), (req, res) => res.render('extra/index',  { user: req.session.user, activePage: 'extra-branches', subPage: 'branches' }));
app.get('/extra/tools',    requireAuth, requireModule('extras'), requireSection('extras'), requireRole('admin'), (req, res) => res.render('extra/tools',  { user: req.session.user, activePage: 'extra-tools' }));
app.get('/tasks',    requireAuth, requireModule('tasks'), requireRole('admin', 'manager', 'operator'), (req, res) => {
  // Sahifa tugmalarni ruxsatga qarab ko'rsatadi (server tekshiruvi baribir qoladi)
  const { hasPermission } = require('./middleware/auth');
  const u = req.session.user;
  const me = {
    id: u.id, role: u.role, name: u.fullName || u.email,
    can: { create: hasPermission(u, 'tasks.create'), edit: hasPermission(u, 'tasks.edit'), delete: hasPermission(u, 'tasks.delete'), changeStage: hasPermission(u, 'deals.change_stage') }
  };
  res.render('tasks/index', { user: u, activePage: 'tasks', me });
});
app.get('/trello',   requireAuth, requireModule('trello'), requireSection('trello'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('kanban/index',   { user: req.session.user, activePage: 'trello' }));
app.get('/kanban',   requireAuth, requireModule('trello'), requireSection('trello'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('kanban/index',   { user: req.session.user, activePage: 'trello' }));
app.get('/instagram', requireAuth, requireModule('instagram'), requireRole('admin', 'manager', 'operator'), requireSection('instagram'), (req, res) => {
  const filter = req.query.filter || 'direct';
  res.render('instagram/index', { user: req.session.user, activePage: 'instagram-' + filter });
});
app.get('/telegram',  requireAuth, requireModule('telegram'), requireRole('admin', 'manager', 'operator'), requireSection('telegram'), (req, res) => res.render('telegram/index',  { user: req.session.user, activePage: 'telegram' }));
app.get('/sms',        requireAuth, requireModule('sms'), requireSection('sms'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('sms/index', { user: req.session.user, activePage: 'sms' }));
app.get('/attendance', requireAuth, requireModule('attendance'), requireSection('attendance'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('attendance/index', { user: req.session.user, activePage: 'attendance' }));
app.get('/telephony', requireAuth, requireModule('telephony'), requireSection('telephony'), requireRole('admin', 'manager', 'operator'), (req, res) => res.render('telephony/index', { user: req.session.user, activePage: 'telephony' }));
app.get('/ai',        requireAuth, requireModule('ai'), requireRole('admin', 'manager', 'operator'), requireSection('ai'), (req, res) => res.render('ai/index',        { user: req.session.user, activePage: 'ai' }));
app.get('/warehouse', requireAuth, requireModule('warehouse'), requireRole('admin', 'manager', 'operator'), requireSection('warehouse'), (req, res) => res.render('warehouse/index', { user: req.session.user, activePage: 'warehouse' }));
// Nasiya va Qarzdorlik sahifalari — tugmalar ruxsatga qarab (server baribir tekshiradi)
function nasiyaMe(u) {
  const { hasPermission } = require('./middleware/auth');
  return { id: u.id, role: u.role, can: {
    create: hasPermission(u, 'nasiya.create'), pay: hasPermission(u, 'nasiya.payment'), edit: hasPermission(u, 'nasiya.edit'),
    debt: hasPermission(u, 'clients.debt'), task: hasPermission(u, 'tasks.create')
  } };
}
app.get('/nasiya',   requireAuth, requireModule('nasiya'), requireRole('admin', 'manager', 'operator'), requireSection('nasiya'), (req, res) => res.render('nasiya/index',    { user: req.session.user, activePage: 'nasiya-list', me: nasiyaMe(req.session.user) }));
app.get('/nasiya/list', requireAuth, (req, res) => res.redirect('/nasiya'));
app.get('/nasiya/qarzdorlar', requireAuth, requireModule('nasiya'), requireRole('admin', 'manager', 'operator'), requireSection('nasiya'), (req, res) => res.render('nasiya/qarzdorlar', { user: req.session.user, activePage: 'nasiya-qarzdorlar', me: nasiyaMe(req.session.user) }));
// Rejalar — "Qo'shimchalar" (extras) moduli: sidebar ham shu modul ostida ko'rsatadi
app.use('/plans', requireAuth, requireModule('extras'), requireRole('admin', 'manager', 'operator'), requireSection('extras'), require('./routes/plans'));
// Dizayn palitrasi — faqat ishlab chiqish muhitida (production'da yo'q)
if (process.env.NODE_ENV !== 'production') {
  app.get('/design-system', requireAuth, requireRole('admin', 'manager'), (req, res) => res.render('design-system/index', { user: req.session.user, activePage: 'design-system' }));
}
app.get('/integrations', requireAuth, requireModule('integrations'), requireRole('admin'), async (req, res) => {
  try {
    const company = await getCompanySettings(req.session.user.tenantId);
    res.render('integrations/index', { user: req.session.user, activePage: 'integrations', company });
  } catch (err) {
    res.render('integrations/index', { user: req.session.user, activePage: 'integrations', company: null });
  }
});

// Operator ham kiradi — faqat Profil/Til tablari (view isAdmin bo'yicha
// cheklaydi). Ilgari admin/manager'gina kira olardi: paroli tiklangan operator
// /settings'ga yo'naltirilib 403 da qolib ketardi (S-01).
app.get('/settings', requireAuth, requireRole('admin', 'manager', 'operator'), async (req, res) => {
  try {
    const tenantId = req.session.user.tenantId;
    const [pipelines, company] = await Promise.all([
      prisma.pipeline.findMany({
        where: { tenantId },
        include: { stages: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
        orderBy: [{ order: 'asc' }, { id: 'asc' }]
      }),
      getCompanySettings(tenantId)
    ]);
    let users = [];
    if (req.session.user?.role === 'admin') {
      users = await prisma.user.findMany({
        where: { tenantId },
        select: { id: true, fullName: true, email: true, phone: true, role: true, isActive: true, allowedSections: true, createdAt: true },
        orderBy: { createdAt: 'desc' }
      });
    }
    // Sozlamalar → Tarif: joriy tarif, sinov muddati, modullar (tenant qatoridan)
    const tariff = edition.planInfo(req.tenant);
    res.render('settings/index', { user: req.session.user, activePage: 'settings', pipelines, company, users, tariff });
  } catch (err) {
    console.error(err);
    res.render('settings/index', { user: req.session.user, activePage: 'settings', pipelines: [], company: {}, users: [], tariff: edition.planInfo(req.tenant) });
  }
});


app.get('/login', (req, res) => {
  if (req.session && req.session.userId) return res.redirect('/');
  const a = Math.floor(Math.random() * 8) + 2;
  const b = Math.floor(Math.random() * 7) + 1;
  if (req.session) {
    req.session.captchaAnswer = a + b;
    req.session.captchaExpires = Date.now() + 10 * 60 * 1000;
  }
  res.render('auth/login', { captchaQuestion: `${a} + ${b}` });
});
// Yangi korxona o'zi ro'yxatdan o'tadi (SaaS): 14 kunlik demo tenant
// (POST /api/auth/register — src/routes/auth.js). Kirgan foydalanuvchiga kerak emas.
app.get('/register', (req, res) => {
  if (process.env.ALLOW_REGISTRATION !== 'true') return res.redirect('/login');
  if (req.session && req.session.userId) return res.redirect('/');
  res.render('auth/register');
});
app.get('/signup', (req, res) => res.redirect('/register'));

// ── ERROR HANDLING ──
app.use((req, res) => {
  if (req.accepts('html') && !req.xhr && !req.path.startsWith('/api/')) {
    // Aniq 404 sahifa (ilgari jim "/"ga yo'naltirilardi — xato URL sezilmasdi)
    return res.status(404).render('errors/not-found', { path: req.originalUrl, loggedIn: !!(req.session && req.session.userId) });
  }
  res.status(404).json({ message: 'Route not found', path: req.originalUrl });
});

// ── Error handler — production'da xavfsiz va to'g'ri yo'naltiruvchi ──
app.use((err, req, res, next) => {
  // Javob allaqachon yuborilgan bo'lsa, ikkinchi marta yozib bo'lmaydi —
  // aks holda "ERR_HTTP_HEADERS_SENT" chiqib, log'ni to'ldirardi.
  if (res.headersSent) return next(err);

  // Baza ulanish havzasi to'lib qolgan (Prisma P2024). Bu vaqtinchalik
  // holat: masalan admin bir vaqtning o'zida o'nlab xodim qo'shsa, har
  // biri parol xeshlashda protsessorni uzoq band qiladi. Bunday paytda
  // "Ichki server xatosi" deyish noto'g'ri — muammo tizimda emas,
  // yuklamada. Foydalanuvchiga qayta urinishni aytamiz.
  const bandmi = err && (err.code === 'P2024' ||
    /timeout exceeded when trying to connect|Timed out fetching a new connection/i.test(err.message || ''));
  if (bandmi) {
    if (req.accepts('html') && !req.xhr && !req.path.startsWith('/api/')) {
      return res.redirect('/login');
    }
    res.setHeader('Retry-After', '3');
    return res.status(503).json({
      message: "Tizim hozir band — bir necha soniyadan keyin qayta urinib ko'ring",
      requestId: req.id
    });
  }

  // Noto'g'ri kiritilgan qiymat (masalan /api/deals/abc → id NaN) Prisma'ga
  // yetib "Argument `id` is missing" bilan yiqilardi va 500 bo'lardi — bu
  // server xatosi emas, so'rov xatosi. P2025 — yozuv topilmadi.
  if (err && err.name === 'PrismaClientValidationError') {
    return res.status(400).json({ message: "So'rov ma'lumotlari noto'g'ri", requestId: req.id });
  }
  if (err && err.code === 'P2025') {
    return res.status(404).json({ message: 'Topilmadi', requestId: req.id });
  }

  const statusCode = err.status || 500;
  console.error(`[ERROR] [Req: ${req.id?.slice(0, 8) || 'N/A'}] ${req.method} ${redactPath(req.path)}:`, err.message);

  // Xatoni bazaga ham yozamiz: Railway konteyneri qayta ishga tushsa
  // konsol loglari yo'qoladi va keyin "nima bo'lgan edi?" degan savolga
  // javob qolmaydi. Faqat server xatolari (5xx) yoziladi — 401/403/404
  // odatiy holat, ularni yozish jurnalni behuda to'ldiradi.
  if (statusCode >= 500) {
    try {
      const { xatoniYoz } = require('./services/errorLog');
      xatoniYoz({
        tenantId: req.user?.tenantId || req.session?.user?.tenantId || null,
        userId: req.userId || req.session?.user?.id || null,
        method: req.method, path: req.originalUrl || req.path,
        statusCode, message: err.message, stack: err.stack, requestId: req.id
      });
    } catch (e) { /* jurnal ishlamasa asosiy javob buzilmasin */ }
  }

  if (req.accepts('html') && !req.xhr && !req.path.startsWith('/api/')) {
    if (statusCode === 401 || statusCode === 403 || err.message?.includes('auth') || err.message?.includes('session')) {
      return res.redirect('/login');
    }
    return res.redirect('/login');
  }

  res.status(statusCode).json({
    message: statusCode >= 500 ? 'Ichki server xatosi' : err.message,
    requestId: req.id
  });
});

const PORT = process.env.PORT || 3000;
const server = http.createServer(app);
// SECURITY: xabar hajmi cheklangan (standart 100 MiB edi) va faqat o'z
// saytimizdan (yoki CORS whitelist'dan) ochilgan sahifalar ulana oladi —
// Cross-Site WebSocket Hijacking himoyasi.
const wss = new WebSocketServer({
  server,
  maxPayload: 64 * 1024,
  verifyClient: ({ origin, req }) => {
    if (!origin) return false;
    let originHost = null;
    try { originHost = new URL(origin).host; } catch (_) { return false; }
    return originHost === req.headers.host || ALLOWED_ORIGIN_SET.has(origin);
  }
});

const cookieSignature = require('cookie-signature');
const { canAccessDeal, canViewAllDeals } = require('./utils/dealAccess');

wss.on('connection', (ws, req) => {
  const cookieHeader = req.headers.cookie || '';
  // SECURITY: session cookie nomi endi '__selo_sid' — shunga mos qidirish
  const sessionIdMatch = cookieHeader.match(/__selo_sid=([^;]+)/) || cookieHeader.match(/connect\.sid=([^;]+)/);
  if (!sessionIdMatch) {
    ws.close(1008, 'Unauthorized');
    return;
  }

  // SECURITY: resolve which tenant this socket belongs to from the
  // server-side session store (never trust a client-supplied tenant id)
  // so broadcast() can avoid sending one company's deal/task data to
  // every other company's open browser tabs.
  // Tenant aniqlangunga qadar xabar yuborilmasligi uchun ws.authenticated = false
  ws.tenantId = null;
  ws.authenticated = false;
  try {
    // SECURITY: cookie albatta imzolangan bo'lishi va imzo to'g'ri bo'lishi
    // shart. Ilgari unsign() xato imzoda false qaytarganda kod "store yo'q"
    // tarmog'iga tushib, soxta cookie bilan ham ulanishga ruxsat berardi.
    const raw = decodeURIComponent(sessionIdMatch[1]);
    const sid = (raw.startsWith('s:') && SESSION_SECRET)
      ? cookieSignature.unsign(raw.slice(2), SESSION_SECRET)
      : false;
    const store = sessionConfig.store;
    if (!sid || !store || typeof store.get !== 'function') {
      ws.close(1008, 'Unauthorized');
      return;
    }
    {
      store.get(sid, (err, sessionData) => {
        if (!err && sessionData && sessionData.user) {
          ws.tenantId = sessionData.user.tenantId || null;
          ws.userId = sessionData.user.id || null;
          ws.role = sessionData.user.role || null;
          // "Barcha sdelkalarni ko'rish" ruxsati — jonli yangilanishlar ham hammasi
          ws.viewAllDeals = canViewAllDeals(sessionData.user);
          ws.sid = sid;
          ws.authenticated = true;
        } else {
          // Session topilmadi yoki yaroqsiz — ulanishni yopish
          ws.close(1008, 'Unauthorized: invalid session');
        }
      });
    }
  } catch (e) {
    console.warn('[WS Auth] Session tenant resolve failed:', e.message);
    ws.close(1008, 'Unauthorized: session error');
  }

  ws.on('error', console.error);
});

// Broadcaster — only reaches sockets belonging to the same tenant as the
// event. Pass { tenantId, ...rest } and every client on another company's
// account is skipped, even though everyone shares one running server.
app.set('wss', wss);
// Fon jarayonlari (SMS rassilka, telefoniya poller) so'rovsiz ham real vaqt
// hodisasini yubora olishi uchun — server ishga tushgan zahoti.
setImmediate(() => {
  try { require('./services/smsCampaign').setBroadcaster(app.get('broadcast')); } catch (_) {}
});

// Logout yoki xodim bloklanganda/o'chirilganda/paroli almashtirilganda uning
// ochiq WebSocket ulanishlari darhol yopiladi (aks holda real vaqt
// ma'lumotini qabul qilishda davom etardi).
app.set('closeSockets', ({ sid, userId } = {}) => {
  wss.clients.forEach((c) => {
    if ((sid && c.sid === sid) || (userId && c.userId === userId)) {
      try { c.close(4001, 'Session ended'); } catch (_) {}
    }
  });
});
app.set('broadcast', (data) => {
  wss.clients.forEach((client) => {
    if (client.readyState === 1 /* WebSocket.OPEN */) {
      // SECURITY: faqat autentifikatsiya qilingan va tenant mos kelgan ulanishlarga yuborish
      if (!client.authenticated) return;
      // SECURITY: tenantId'siz hodisa hech kimga yuborilmaydi (ilgari HAMMAGA
      // ketardi — boshqa kompaniyalarga ham).
      if (!data || data.tenantId === undefined || data.tenantId === null) return;
      if (client.tenantId !== data.tenantId) return;
      // SECURITY: sdelka hodisasi (to'liq sdelka obyekti bilan) faqat uni
      // ko'rish huquqi borlarga — admin, egasi/menejeri yoki biriktirilmagan
      // bo'lsa hammaga. Ilgari kompaniyadagi har bir operator brauzeri
      // boshqalarning sdelkalarini (summa, mijoz telefoni) qabul qilardi.
      if (data.deal && client.role !== 'admin' && !client.viewAllDeals && !canAccessDeal(data.deal, client.userId, client.role)) return;
      client.send(JSON.stringify(data));
    }
  });
});

// Start HTTP server INSTANTLY
server.listen(PORT, () => {
  console.log(`
   ╔══════════════════════════════════════╗
   ║   Selo CRM — Running on :${PORT}     ║
   ╚══════════════════════════════════════╝`);

  // Run background bootstrap asynchronously
  (async () => {
    try {
      await initializeDatabase();
      startBackgroundJobs({ broadcast: app.get('broadcast') });

      // Kunlik zaxira: boot'da + har soat "oxirgisi 24 soatdan eski" tekshiruvi
      // (audit O-03). BACKUP_AUTO=false bilan o'chiriladi (masalan sinov muhiti).
      if (process.env.NODE_ENV !== 'test' && process.env.BACKUP_AUTO !== 'false') {
        require('./services/backupService').startBackupScheduler();
      }

      // Lid signallari: eski lidlarning "Ko'tarmadi" hisoblagichi va birinchi
      // javob vaqti bosqichlar tarixidan BIR MARTA to'ldiriladi (kompaniya bo'yicha)
      // Fon vazifalari so'rov kontekstidan tashqarida — hasModule() bu yerda
      // BUILD tarifiga (EDITION) qaraydi: tenant o'z tarifida modulga ega
      // bo'lmasa, marshrut (requireModule) baribir yopiq; fon ishi esa
      // shunchaki bo'sh jadvallarni ko'rib o'tadi.
      if (edition.hasModule('dealSignals') && process.env.NODE_ENV !== 'test') {
        require('./services/dealSignals').backfillAll().catch(e => console.warn('[Lid signallari] backfill:', e.message));
      }

      // Markaziy bank valyuta kurslari (faqat 'multiCurrency' moduli bor tarifda)
      if (edition.hasModule('multiCurrency') && process.env.NODE_ENV !== 'test') {
        require('./services/currency').start().catch(e => console.warn('[Valyuta] start:', e.message));
      }

      // Moizvonki webhook yubormaydi — API'sidan har daqiqada so'rab
      // (poll) qo'ng'iroqlarni olib turamiz.
      // Telefoniya moduli yo'q tarifda so'rovchi umuman ishga tushmaydi:
      // aks holda har daqiqada bo'sh so'rov ketardi.
      if (edition.hasModule('telephony')) {
        const { startMoizvonkiPolling } = require('./services/telephony/moizvonkiPoller');
        startMoizvonkiPolling(app.get('broadcast'));
      }

      // Telegram shaxsiy profil (MTProto) — ulangan kompaniyalarning kiruvchi
      // xabarlarini CRM chatiga olib kelish. Telegram yo'q tarifda ishga tushmaydi.
      if (edition.hasModule('telegram') && process.env.NODE_ENV !== 'test') {
        const tgMtproto = require('./services/telegramMtproto');
        tgMtproto.setBroadcast(app.get('broadcast'));
        tgMtproto.startAll().catch(e => console.warn('[Telegram MTProto] startAll:', e.message));
      }
    } catch (err) {
      console.error('[Background Bootstrap Warning]', err);
    }
  })();
});

// Global rejection & exception handlers
// Ushlanmagan xatolar ham jurnalga tushadi — bular eng xavflisi,
// chunki ular so'rov kontekstisiz yuz beradi va konsoldan boshqa
// hech qayerda iz qoldirmasdi.
function global_xatoYoz(turi, xato) {
  try {
    const { xatoniYoz } = require('./services/errorLog');
    xatoniYoz({
      tenantId: null, userId: null, method: 'PROCESS', path: turi,
      statusCode: 500,
      message: (xato && xato.message) || String(xato),
      stack: (xato && xato.stack) || null,
      requestId: null
    });
  } catch (e) {}
}

process.on('unhandledRejection', (reason, promise) => {
  console.error('[Unhandled Rejection] at:', promise, 'reason:', reason);
  global_xatoYoz('unhandledRejection', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Uncaught Exception] Xatolik:', error);
  global_xatoYoz('uncaughtException', error);
  handleShutdown('uncaughtException');
});

// Graceful shutdown
async function handleShutdown(signal) {
  console.log(`\n[Shutdown] Received ${signal}. Starting graceful shutdown...`);
  stopBackgroundJobs();
  require('./services/backupService').stopBackupScheduler();
  require('./services/currency').stop();
  if (edition.hasModule('telegram')) {
    await require('./services/telegramMtproto').stopAll().catch(() => {});
  }

  server.close(async () => {
    console.log('[Shutdown] HTTP server closed.');
    try {
      await prisma.$disconnect();
      console.log('[Shutdown] Database connection closed.');
    } catch (e) {}
    process.exit(0);
  });

  if (typeof server.closeAllConnections === 'function') {
    setTimeout(() => server.closeAllConnections(), 2000);
  }

  // Force exit after 10s if hung
  setTimeout(() => {
    console.error('[Shutdown] Forced exit due to timeout.');
    process.exit(1);
  }, 10000);
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

module.exports = { app, server };
