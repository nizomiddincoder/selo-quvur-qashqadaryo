# Selo CRM — Xavfsizlik siyosati va operatsion qo'llanma

| | |
|---|---|
| Mahsulot | Selo CRM (Node.js 20 / Express 4 / EJS / Prisma 5 / PostgreSQL) |
| Tariflar | Boshlang'ich (`basic`), Standart (`pro`), Premium (`premium`) — bitta kod bazasi |
| Hujjat holati | Tashqi audit uchun, kod holati: `pre-audit-2026-10-05..HEAD` |
| Bog'liq hujjatlar | [docs/audit/ARCHITECTURE.md](docs/audit/ARCHITECTURE.md) · [docs/audit/THREAT-MODEL.md](docs/audit/THREAT-MODEL.md) · [docs/audit/DATA-INVENTORY.md](docs/audit/DATA-INVENTORY.md) · [docs/audit/FINDINGS.md](docs/audit/FINDINGS.md) |

Bu hujjat kodda **amalda mavjud** himoya mexanizmlarini tavsiflaydi. Har bir bandda
manba fayl ko'rsatilgan. Qoldiq risklar ataylab ochiq yozilgan (to'liq ro'yxat —
`THREAT-MODEL.md`, "Qoldiq risklar" bo'limi).

---

## 1. Xavfsizlik modeli — umumiy ko'rinish

- **Joylashtirish:** har bir mijoz kompaniyasi uchun alohida Railway xizmati + alohida PostgreSQL
  (single-company deployment). Kodda `tenantId` bo'yicha ajratish va "platforma egasi"
  (`User.isPlatformOwner`) tushunchasi ham bor; ular bitta o'rnatma ichida qo'shimcha qatlam
  sifatida ishlaydi. Ommaviy ro'yxatdan o'tish yo'q (`/signup`, `POST /api/auth/signup` — doim 403/redirect).
- **Tarif (edition):** `src/config/edition.js` dagi `EDITION` konstantasi kodga qattiq yozilgan
  (env orqali o'zgartirib bo'lmaydi). Basic/Pro repolari `scripts/sync-edition.js` bilan shu
  repodan faqat `EDITION` qatori o'zgartirilib yasaladi. `requireModule(name)` tarifda yo'q modul
  marshrutlariga **404** qaytaradi. Bu litsenziya chegarasi — **avtorizatsiya nazorati emas**.
- **Qatlamlar (so'rov tartibi, `src/server.js`):** compression → CSP nonce → Helmet → CORS →
  body parser (1 MB / 15 MB) → hpp → session (Postgres store) → statik fayllar va `/uploads` →
  request-id → `/health`, `/ready` → so'rov logi (yo'l redaksiyasi bilan) → `/api` rate limit
  (600/daq) → edition locals → `resolveTenant` → CSRF → marshrutlar (`protect` /
  `requireAuth`, `requireRole`, `requireSection`, `requirePermission`, egalik qoidasi) →
  404 → markaziy xato ishlovchi (stack trace qaytarilmaydi).
- **Fail-closed:** `requireAuth` (sahifalar) baza xatosida **503** qaytaradi; `protect` (API) — 500.
  Ikkalasi ham har so'rovda foydalanuvchini bazadan qayta o'qiydi (rol, `isActive`,
  tenant holati, parol o'zgargani).

## 2. Autentifikatsiya

### 2.1 Brauzer sessiyasi

| Parametr | Qiymat | Manba |
|---|---|---|
| Saqlash | PostgreSQL, `session` jadvali (`connect-pg-simple`); production'da store ulanmasa server ishga tushmaydi (`process.exit(1)`) | `src/server.js` |
| Cookie nomi | `__selo_sid` | `src/server.js` |
| Cookie bayroqlari | `HttpOnly`, `Secure` (production), `SameSite=Lax`, `Path=/`, domain qo'yilmagan (host-only) | `src/server.js` |
| Cookie muddati | `SESSION_MAX_AGE_MS`, standart 8 soat. `rolling` yoqilmagan | `src/server.js` |
| Mutlaq muddat | `SESSION_ABSOLUTE_HOURS`, standart 12 soat, `loginAt` dan hisoblanadi; sahifa va API'da tekshiriladi | `src/server.js` (`sessionTooOld`), `src/middleware/auth.js` (`protect`) |
| Session fixation | Login'da `req.session.regenerate()`, keyin yangi CSRF token, `session.save()` dan keyin javob | `src/routes/auth.js` |
| Parol o'zgarishi | Sessiyadagi `passwordHash` bazadagidan farq qilsa sessiya yo'q qilinadi (barcha qurilmalarda chiqish) | `src/middleware/auth.js`, `src/server.js` |
| Bloklash | `isActive=false` yoki tenant `suspended` — keyingi so'rovda sessiya yo'q qilinadi | o'sha joylar |
| Logout | Faqat `POST /api/auth/logout` (CSRF himoyasida). `GET /api/auth/logout` faqat redirect qiladi | `src/routes/auth.js` |
| Sir | `SESSION_SECRET` ≥ 32 belgi; production'da yo'q bo'lsa server ishga tushmaydi, qisqa bo'lsa har startda ogohlantirish | `src/server.js` |

### 2.2 Login himoyasi (`POST /api/auth/login`, `src/routes/auth.js`)

1. Rate limit: 20 so'rov/daqiqa (IP + marshrut), `GET /api/auth/captcha` — 30/daq.
2. Kirish turlari: `email`, `password` faqat string; uzunlik ≤ 254 / ≤ 200.
3. **Captcha har doim majburiy:** matematik savol javobi faqat sessiyada, bir martalik
   (har urinishda o'chiriladi), muddati 5–10 daqiqa. Sessiyada javob bo'lmasa — rad etiladi.
4. **Brute-force (ikki qatlam, xotirada):**
   - `email + IP`: 5 xato → 15 daqiqa blok;
   - faqat `email` (tarqatilgan hujum): 30 xato / 15 daqiqa → blok.
   Yozuvlar oyna tugagach tozalanadi.
5. Noma'lum email uchun ham bcrypt (dummy hash) bajariladi, javob bir xil `401` — email mavjudligi
   matn yoki vaqt bo'yicha oshkor bo'lmaydi.
6. Parollar bcrypt, cost 12.
7. Barcha natijalar `audit_logs` ga yoziladi (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `LOGIN_BLOCKED`).

Parol siyosati (yangi parol): kamida 8 belgi, 1 katta harf, 1 raqam; `/api/auth/register` va
`/api/auth/change-password` qo'shimcha ravishda maxsus belgini talab qiladi
(`src/routes/auth.js` va `src/routes/settings.js` — ikki xil funksiya, qarang `THREAT-MODEL.md`).

### 2.3 API tokenlar (Bearer JWT)

- Faqat konsoldan: `node generate-api-token.js <admin-email> [1d..90d]` (standart 30d).
  Token faqat faol **admin** uchun chiqariladi.
- Algoritm faqat `HS256` (`jwt.verify(..., { algorithms: ['HS256'] })`), kalit `JWT_SECRET`
  (≥ 32 belgi, production'da majburiy).
- Payload: `{ id, pv, scope: 'api' }`. `pv` = `sha256(bcrypt_hash)` ning birinchi 16 hex belgisi.
  `pv` majburiy: **parol o'zgarsa shu foydalanuvchining barcha tokenlari bekor bo'ladi**;
  eski formatdagi (ichida `passwordHash` bo'lgan yoki `pv`'siz) tokenlar rad etiladi.
- Har so'rovda foydalanuvchi bazadan o'qiladi (`isActive`, tenant holati).
- Alohida tokenni bekor qilish mexanizmi yo'q: bekor qilish = admin parolini almashtirish
  yoki `JWT_SECRET` ni almashtirish (barcha tokenlar).
- Brauzer login'i JWT qaytarmaydi.

### 2.4 Birinchi admin va parolni tiklash

- Birinchi admin faqat `DEFAULT_ADMIN_EMAIL` / `DEFAULT_ADMIN_PASSWORD` orqali, bazada tenant 1
  uchun admin bo'lmaganda yaratiladi (`src/startup/initDb.js`). Bu akkaunt `isPlatformOwner=true`.
- HTTP orqali "birinchi foydalanuvchi" yoki favqulodda tiklash endpoint'lari **yo'q**
  (`emergency-reset`, `emergency-wipe` olib tashlangan — commit `b94dffd`).
- Konsol vositalari: `node reset-password.js <email> <yangi_parol>` (5-bo'lim) va
  `FORCE_ADMIN_RESET=true` + `DEFAULT_ADMIN_PASSWORD` (keyingi ishga tushishda admin parolini
  yangilaydi; ishlatilgandan keyin o'zgaruvchini darhol olib tashlang).

## 3. Avtorizatsiya

### 3.1 Rollar

| Rol | Doira |
|---|---|
| `admin` | O'z kompaniyasida hamma narsa: xodimlar, ruxsatlar, integratsiyalar, sozlamalar, barcha sdelkalar |
| `manager` | `allowedSections` **yozilmagan** bo'lsa — barcha bo'lim va amallar; yozilgan bo'lsa — faqat yozilgani. Sdelkalarda egalik qoidasi amal qiladi |
| `operator` | Faqat berilgan bo'lim va amallar; egalik qoidasi |
| Platforma egasi (`isPlatformOwner`) | Admin + `/api/settings/backups` (zaxiralar). Uni faqat o'zi o'zgartira oladi |

Noma'lum rol satri hech qanday ruxsat olmaydi (`src/middleware/auth.js`: cheklovsiz kirish faqat
`role === 'manager'` uchun). Rol faqat `admin|manager|operator` qiymatlarini oladi
(`src/routes/settings.js` `VALID_ROLES`). Kompaniyada oxirgi faol admin pasaytirilmaydi/o'chirilmaydi.

### 3.2 Bo'limlar va amallar

- Saqlash: `User.allowedSections` (JSON). Yangi format `{ "sections": [...], "actions": ["deals.delete", ...] }`;
  eski format — massiv (faqat bo'limlar, **amallarsiz**).
- `hasSectionAccess` / `requireSection(section)`, `hasPermission` / `requirePermission("modul.amal")`
  — `src/middleware/auth.js`. Katalog: `src/config/permissions.js` (tarifga bog'langan).
- Qoida: bo'lim yopiq bo'lsa, uning amallari ham yopiq; `deals`, `clients`, `tasks` — yadro
  (bo'lim tekshiruvisiz, faqat amal).
- Saqlashda faqat katalogdagi kalitlar qabul qilinadi; faqat `manager`/`operator` ruxsatlari
  o'zgartiriladi (`PATCH /api/settings/permissions`, admin).

### 3.3 Sdelka egaligi (record-level)

Yagona manba — `src/utils/dealAccess.js`:

- `admin` — barcha sdelkalar;
- boshqalar — `managerId = null` (biriktirilmagan), `managerId = o'zi`, `ownerId = o'zi`
  yoki o'ziga biriktirilgan vazifasi bor sdelkalar.

`canAccessDeal`, `dealOwnershipWhere`, `loadAccessibleDeal` sdelka ro'yxati/kartasi, ichki
resurslar (activity, installments, expenses, ai-insights), vazifalar, global qidiruv, mijoz kartasi,
nasiya, eksport, AI chat vositalari va WebSocket `deal_*` hodisalarida qo'llanadi. Ruxsat bo'lmasa
**404** (mavjudlik oshkor qilinmaydi). Sdelka PATCH: `status` → `deals.change_stage`;
`managerId/ownerId` → admin/manager (operator faqat o'zini); `createdAt` → faqat admin;
`clientId` → shu tenant.

### 3.4 Tenant ajratish

Barcha so'rovlar `req.user.tenantId` bo'yicha filtrlanadi; `tenantId` hech qachon mijozdan
olinmaydi. Webhook'larda tenant URL'dagi tokendan aniqlanadi. `resolveTenant`
(`src/middleware/tenant.js`) sarlavha/subdomen orqali tenant tanlamaydi.

### 3.5 Tarif (edition) gating

`requireModule` marshrut darajasida (`src/server.js`) va modulga xos sozlama yozuvlarida
(`src/routes/settings.js`: `ai-providers`, `kpi-config`, `warehouse-config`, `expense-categories`,
`instagram`, `umnico`, `moizvonki`). Regressiya testi tarifda yo'q har bir modul 404 qaytarishini
tekshiradi (`tests/accessControl2.test.js`).

## 4. Brauzer xavfsizligi

### 4.1 CSRF (`src/middleware/csrf.js`)

- Sinxronlashtirilgan token: sessiyada `csrfToken` (32 bayt), faqat serverda yaratiladi; brauzerga
  `XSRF-TOKEN` cookie va `<meta name="csrf-token">` orqali beriladi.
- POST/PUT/PATCH/DELETE: `X-CSRF-Token` / `X-XSRF-Token` sarlavhasi yoki `_csrf` maydoni,
  `crypto.timingSafeEqual` bilan solishtiriladi.
- Istisnolar — faqat aniq regex'lar: `/api/webhook(s)/*`, `/api/1c/:token`,
  `/api/telephony/webhook[/:token]`, `/api/instagram/webhook[/:token]`, `/api/umnico/webhook[/:token]`,
  `/api/auth/login`, `/api/auth/captcha`.
- `Authorization: Bearer` CSRF'ni faqat **sessiya cookie'si yo'q** bo'lganda chetlab o'tadi.
- Login CSRF: `SameSite=Lax` sababli saytlararo POST'da sessiya cookie'si yuborilmaydi va
  captcha javobi sessiyada bo'lmaydi — login rad etiladi.

### 4.2 CORS (`src/server.js`)

- Aniq moslik (`Set`), `credentials: true`. Ruxsat: so'ralgan hostning o'zi (same-origin),
  `https://selo.uz`, `https://www.selo.uz`, `https://selo.up.railway.app`, `CORS_ORIGINS`
  (vergul bilan), development'da `localhost/127.0.0.1:3000/3001`.
- Rad etilgan origin — CORS sarlavhalarisiz javob (500 emas). `Origin`'siz so'rovlar o'tadi
  (server-server; CORS brauzer nazorati).

### 4.3 Content-Security-Policy va boshqa sarlavhalar (Helmet)

```
default-src 'self';
script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com;
script-src-attr 'unsafe-inline';
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com;
font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com data:;
img-src 'self' data: blob: https:;   media-src 'self' data: blob: https:;
connect-src 'self' wss://<host> ws://<host>;
frame-src 'self' https://*.wazzup24.com;
object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';
upgrade-insecure-requests   (faqat production)
```

**Ochiq aytilgan qoldiq risk:** `script-src` va `script-src-attr` da `'unsafe-inline'` bor —
shablonlarda yuzlab inline `onclick` va nonce'siz `<script>` bloklari mavjud. Demak CSP inline
XSS'ni **to'xtatmaydi**. Kompensatsiya:

- chiqishni kontekstga mos kodlash hamma joyda: `public/js/main.js` dagi `escHtml`, `jsArg`
  (inline handler argumentlari), `safeUrl`, `safeColor`, `safeClass`; `<script>` ichidagi JSON
  `<` ni escape qiladi (commit `bbab530`, ~45 sink, 33 view);
- server tomonda stil maydonlari tekshiruvi (`src/middleware/validateStyle.js`);
- `connect-src` faqat o'z host — XSS bo'lsa ham `fetch`/WebSocket orqali tashqi domenga
  ma'lumot yuborish bloklanadi (`img-src https:` orqali GET-kanal qoladi);
- tashqi skriptlar faqat ikki CDN'dan; `object-src 'none'`, `frame-ancestors 'none'`.

Boshqa sarlavhalar: HSTS (1 yil, `includeSubDomains`, `preload`), `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
`X-Permitted-Cross-Domain-Policies: none`. `X-Request-Id` faqat `[A-Za-z0-9_-]{8,64}` bo'lsa qabul qilinadi.

## 5. Kirish ma'lumotlari va so'rov cheklovlari

| Nazorat | Qiymat | Manba |
|---|---|---|
| JSON / urlencoded tana | 1 MB; 15 MB faqat: kanban ilovalari, instagram/telegram `upload-base64`, `auth/profile`, `/api/webhook(s)`, `/api/1c` | `src/server.js` |
| 1C XML | `text/*`, 25 MB | `src/routes/oneC.js` |
| Excel import | multer memory, 5 MB, `.xlsx/.xls` | `deals.js`, `clients.js`, `nasiya.js` |
| HTTP parameter pollution | `hpp` body parser'lardan keyin | `src/server.js` |
| Rate limit (xotirada, IP bo'yicha) | `/api` 600/daq; login 20; captcha 30; register 20; AI chat 40; Meta lead webhook 100; 1C 60 | `src/middleware/security.js` |
| SQL | Prisma; raw SQL statik yoki parametrlangan (`$executeRaw` tagged template) | — |
| Mass assignment | Yozish marshrutlari maydonlarni aniq tanlaydi | — |
| CSV eksport | `= + - @` bilan boshlanuvchi qiymatlar neytrallanadi | dashboard/KPI/AI eksportlari |

Rate limit va brute-force hisoblagichlari jarayon xotirasida: restart'da nolga tushadi va bir
nechta replika o'rtasida bo'linmaydi (hozirgi topologiya — bitta replika).

## 6. Fayl yuklash va `/uploads`

| Tur | Yo'l | Nom | Tekshiruv | Kirish |
|---|---|---|---|---|
| Instagram chat media | `UPLOADS_DIR/inst_<uuid>.<ext>` | `crypto.randomUUID()` | kengaytmalar ro'yxati + magic bytes (`src/utils/fileSniff.js`) | **Ommaviy capability URL** (Wazzup/Meta mijozga yetkazish uchun yuklab oladi) |
| Telegram chat media | `UPLOADS_DIR/tg_<uuid>.<ext>` (`src/routes/telegramChat.js`) | UUID | o'sha | o'sha (eslatma: amalda `telegram.js` dagi marshrut birinchi ishlaydi — `THREAT-MODEL.md`) |
| Vazifa ilovalari | `UPLOADS_DIR/tasks/task_<uuid>.<ext>` | UUID | allowlist (rasm, PDF, Office, audio/video, zip/rar, txt/csv) + magic bytes, ≤ 10 MB | Login + fayl o'z tenantining vazifasiga tegishli (`src/server.js`, `/uploads/tasks`) |
| Avatar | `User.avatar` (data URL ≤ 2 MB, faqat png/jpg/gif/webp; yoki `https://`, `/uploads/`) | — | regex | — |

Barcha `/uploads` javoblari: `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; img-src 'self'; media-src 'self'; sandbox`,
`Cache-Control: private`, dotfile'lar rad etiladi, katalog indeksi yo'q. Rasm/audio/video/PDF
bo'lmagan **har qanday** fayl `Content-Disposition: attachment` va
`application/octet-stream` bilan beriladi. Fayl URL'i `PUBLIC_BASE_URL` asosida yasaladi
(`Host` sarlavhasiga tayanmaslik uchun). Vazifa ilovasi o'chirilganda fayl ham diskdan o'chiriladi.

## 7. Webhook xavfsizligi

| Endpoint | Autentifikatsiya | Qo'shimcha |
|---|---|---|
| `POST /api/webhook(s)/lead/:token?` (Make/Zapier) | Tenant `webhookToken` — sarlavha `X-CRM-Webhook-Token`/`X-Yuboraman-Token`, `?token=` yoki yo'l; legacy `WEBHOOK_SECRET_TOKEN` → tenant 1 | — |
| `POST /api/webhook(s)/yuboraman/:token?` | O'sha; legacy `YUBORAMAN_SECRET_TOKEN` | Production'da tana loglanmaydi |
| `GET /api/webhook(s)/:token?` (Meta verify) | `hub.verify_token` = `VERIFY_TOKEN`/`WEBHOOK_VERIFY_TOKEN` (standart qiymat yo'q) | `hub.challenge` faqat `[A-Za-z0-9_.-]{1,256}`, `text/plain` |
| `POST /api/webhook(s)/:token?` (Meta Lead Ads) | IP allow-list (Meta IPv4 diapazonlari + `2a03:2880::/32`, faqat production) → 100/daq → **HMAC `X-Hub-Signature-256` (`APP_SECRET`), production'da majburiy**, `timingSafeEqual` → tenant token | 200 darhol qaytariladi; token mos kelmasa hodisa tashlab yuboriladi |
| `POST /api/webhook(s)/telegram/:token?` | Tenant token (yo'l yoki `?token=`); aks holda legacy `TELEGRAM_WEBHOOK_SECRET` = `X-Telegram-Bot-Api-Secret-Token` | Tenant token bilan kelganda secret sarlavha **talab qilinmaydi** |
| `GET/POST /api/instagram/webhook/:token?` (Wazzup / Meta Instagram) | Tenant token (yoki legacy `WEBHOOK_SECRET_TOKEN`); `body.object === 'instagram'` bo'lsa HMAC ham | Verify token: `CompanySettings.instagramVerifyToken` yoki `INSTAGRAM_VERIFY_TOKEN` |
| `POST /api/umnico/webhook/:token` | Tenant token (majburiy) | Xom tana faqat `LOG_RAW_PAYLOADS` bilan |
| `POST /api/telephony/webhook/:token?` | Tenant token (yoki legacy); ixtiyoriy umumiy sir (`TELEPHONY_VERIFY_SIGNATURE=true` + `TELEPHONY_WEBHOOK_SECRET`) | Javob faqat `{success, duplicate}`; idempotentlik kaliti tenant bo'yicha, 10 daq TTL |
| `ALL /api/1c/:token` | Tenant token | 60/daq, javob `text/plain`, ichki xato matni qaytarilmaydi |

**Token:** `Tenant.webhookToken` — 24 tasodifiy bayt (base64url) yangi o'rnatmalarda
(`src/startup/initDb.js`); eski tenantlarda `cuid()` bo'lishi mumkin.
**Rotatsiya:** `POST /api/settings/webhook-token/rotate` (admin, audit `WEBHOOK_TOKEN_ROTATED`) va
Integratsiyalar sahifasidagi tugma. Eski token darhol ishlamay qoladi — **barcha** integratsiya
URL'larini yangilash kerak. Avtomatik rotatsiya yo'q.
**Log redaksiyasi:** so'rov va xato loglarida 20+ belgili yo'l bo'laklari `[REDACTED]`
(`redactPath`, `src/server.js`). Istisnolar `THREAT-MODEL.md` da.

## 8. SSRF himoyasi (`src/utils/safeFetch.js`)

Webhook'dan kelgan URL'larni server yuklashi kerak bo'lganda (qo'ng'iroq yozuvi → AI tahlil):

- faqat `http/https`, URL ichida login/parol taqiqlangan;
- IP **ulanish paytida** tekshiriladi (`lookup` hook): loopback, RFC1918, link-local/metadata
  (`169.254/16`), CGNAT (`100.64/10`), `0/8`, `198.18/15`, multicast/reserved, IPv6 `::1`,
  ULA `fc00::/7`, link-local `fe80::/10`, IPv4-mapped — rad etiladi (DNS rebinding'ga chidamli);
- redirect'lar qo'lda, har biri qayta tekshiriladi (≤ 3);
- hajm oqim davomida cheklanadi (standart 20 MB), timeout.

Boshqa SSRF yo'llari: `POST /api/telephony/hangup` brauzerdan `recordingUrl` qabul qilmaydi;
Web Push obunasi faqat rasmiy push xizmatlari hostlariga (`src/routes/push.js`);
Moizvonki subdomeni DNS-label sifatida tekshiriladi. Test: `tests/ssrf.test.js`.

## 9. Sirlarni boshqarish

- **Integratsiya sirlari** (`CompanySettings`: `telegramSessionString`, `telegramApiHash`,
  `instagramAccessToken`, `wazzupApiKey`, `umnicoApiToken`, `moizvonkiApiKey`,
  `telephonyApiKey`, `telephonyApiSecret`, `ai*Key`) API yoki HTML orqali **hech qachon
  qaytarilmaydi**: admin `has_<maydon>` bayroqlarini, boshqalar faqat ko'rinish maydonlarini oladi
  (`toSafeSettings`, `src/routes/settings.js`). Integratsiyalar sahifasi "saqlangan, ••••1234"
  ko'rsatadi; bo'sh maydon = eski qiymat saqlanadi. Diagnostika eksporti `*Key/*Secret/*Token/*Hash/
  *Password/SessionString` maydonlarini `null` qiladi.
- Bazada **ochiq matnda** saqlanadi (kirish nazorati bilan himoyalangan, at-rest shifrlash yo'q) —
  qoldiq risk `INT-09`.
- **Muhit sirlari:** production'da `SESSION_SECRET`, `JWT_SECRET` umuman bo'lmasa ishga
  tushmaydi, 32 belgidan qisqa bo'lsa har startda ogohlantiradi (almashtiring); `BACKUP_ENCRYPTION_KEY` bo'lmasa zaxira yozilmaydi; `APP_SECRET` bo'lmasa Meta
  webhook POST'lari 500 bilan rad etiladi. `ALLOW_INSECURE_TLS` production'da e'tiborga olinmaydi.
- AI kalitlari HTTP sarlavhada yuboriladi (Gemini — `x-goog-api-key`). Meta Graph API tokeni
  Graph API talabiga ko'ra URL query'da (`access_token=`) yuboriladi.

## 10. Zaxira nusxalar

| | Ilova ichidagi kunlik zaxira | CLI to'liq zaxira |
|---|---|---|
| Manba | `src/services/backupService.js` — boot'da (bootstrap'dan keyin) va har soatda "oxirgisi 24 soatdan eski yoki yo'q" tekshiruvi; platforma egasi qo'lda ham. (Ilgari yalang'och `setInterval(24h)` — Railway'da restart taymerni nollagani uchun amalda ishlamasdi, audit O-03) | `npm run db:backup` → `scripts/backup_database.js` |
| Tarkib | users (parolsiz), clients, deals, tasks, stages, pipelines, warehouseStock, expenses | `src/config/backupTables.js` dagi 47 jadval (sxemadagi hamma model, `session` dan tashqari), shu jumladan `user` (bcrypt hash), `companySettings` (integratsiya sirlari), xabarlar, qo'ng'iroqlar, `closedPeriod`, `dealPayment`, `audit_logs`, `error_logs`; tiklash bitta tranzaksiyada — `tests/backupRestore.test.js` round-trip |
| Joy | `PERSISTENT_DATA_DIR/backups` | o'sha `BACKUPS_DIR` (`PERSISTENT_DATA_DIR/backups`, bo'lmasa `./backups`); fayl `full_backup_<vaqt>.json(.enc)` + `full_backup_LATEST` |
| Saqlash | oxirgi **14** fayl | qo'lda |
| Shifrlash | AES-256-GCM, kalit `scrypt(BACKUP_ENCRYPTION_KEY, salt)`, har faylga alohida 16-bayt salt va 12-bayt IV, 16-bayt teg; format `SELOENC1|salt|iv|tag|ct`; fayl `0600` | o'sha |
| Shifrsiz | production'da hech qachon | faqat production'dan tashqarida va `--plaintext` bilan |
| Yuklab olish | `GET /api/settings/backups/download/:filename` — faqat platforma egasi, nom shabloni, audit `BACKUP_DOWNLOADED` | — |

**Tiklash** (bazani to'liq tozalaydi):

```bash
ALLOW_RESTORE=true node scripts/restore_database.js <fayl.json.enc> --yes
```

`BACKUP_ENCRYPTION_KEY` kerak; teg mos kelmasa (fayl o'zgartirilgan) — xato. Ilova ichidagi
qisman zaxira formatini rad etadi. Tiklashdan keyin barcha serial sequence'lar katalogdan
topilib `MAX(id)+1` ga tenglanadi. `BACKUP_ENCRYPTION_KEY` yo'qolsa zaxiralar tiklanmaydi —
kalitni alohida parol menejerida saqlang. Platforma darajasidagi (Railway Postgres) zaxiralar
bu mexanizmdan alohida.

## 11. Loglash va shaxsiy ma'lumotlarni niqoblash

- `src/utils/logSafe.js`: `maskPhone` (`***1234`), `maskName` (`A***`), `rawPayload` (faqat kalitlar
  ro'yxati). To'liq xom payload faqat `LOG_RAW_PAYLOADS=true` **va** `NODE_ENV !== production`.
- So'rov va xato loglarida webhook tokenlari (uzun yo'l bo'laklari) niqoblanadi.
- `audit_logs`: login/logout, register, profil, webhook kelishi, lead qabul, AI so'rovi (savolning
  birinchi 200 belgisi), AI injection bloki, webhook token rotatsiyasi, zaxira yuklab olish,
  ruxsatlar matritsasi; IP va User-Agent bilan.
- `error_logs`: faqat 5xx, 30 kundan eskisi har kuni o'chiriladi.
- Konsol loglari hosting (Railway) tomonida saqlanadi — uchinchi tomon.

## 12. Demo simulyatsiya (`DEMO_SIMULATION`)

`src/config/demo.js`: `DEMO_SIMULATION=true` **va** `NODE_ENV !== production` bo'lgandagina:
chatga xabar yuborilganda soxta "mijoz javobi" yoziladi; AI kaliti bo'lmasa qo'ng'iroqqa o'ylab
topilgan transkript va ball beriladi. Sabab: bu generatorlar ilgari doim yoqilgan edi va haqiqiy
bazaga mijoz aytmagan gaplarni hamda operator KPI/oyligiga ta'sir qiluvchi soxta baholarni
yozardi (`INT-03`). Demo rejimi o'chiq bo'lsa va AI tahlil imkonsiz bo'lsa
`POST /api/telephony/calls/:id/analyze` 422 qaytaradi (soxta natija yozilmaydi).
Demo ma'lumot generatorlari (`seed-data.js`, `scripts/reset-data.js`, `scripts/seed_demo_showcase.js`,
`scripts/apply_presentation_data.js`) uchta shart bilan himoyalangan: `NODE_ENV !== production`,
`ALLOW_DEMO_SEED=true`, `--yes` (`scripts/_guard.js`).

---

## 13. Operatsion qo'llanma (runbook)

### 13.1 Muhit o'zgaruvchilari

**Production'da majburiy**

| O'zgaruvchi | Izoh |
|---|---|
| `NODE_ENV=production` | Secure cookie, `trust proxy 1`, HMAC majburiyligi, IP allow-list, xato matnlarini yashirish |
| `DATABASE_URL`, `DIRECT_URL` | PostgreSQL. `DATABASE_SSL` (standart yoqiq), `DATABASE_SSL_STRICT=true` — CA tekshiruvi (tavsiya) |
| `SESSION_SECRET` | ≥ 32 belgi, tasodifiy |
| `JWT_SECRET` | ≥ 32 belgi, tasodifiy, `SESSION_SECRET` dan farqli |
| `BACKUP_ENCRYPTION_KEY` | ≥ 32 belgi; bo'lmasa zaxira yozilmaydi |
| `PERSISTENT_DATA_DIR` | Railway Volume yo'li (`/data`); bo'lmasa yuklangan fayl va zaxiralar har deploy'da yo'qoladi |
| `PUBLIC_BASE_URL` | Masalan `https://crm.kompaniya.uz` |
| `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_PASSWORD` | Birinchi ishga tushish uchun; admin yaratilgach parolni o'zgartiring va o'zgaruvchini olib tashlang |

**Integratsiyaga qarab**

| O'zgaruvchi | Qachon |
|---|---|
| `APP_SECRET` | Meta Lead Ads / Instagram native webhook (production'da HMAC majburiy) |
| `VERIFY_TOKEN` yoki `WEBHOOK_VERIFY_TOKEN` | Meta Lead Ads webhook tasdiqlash (`GET /api/webhook`) |
| `INSTAGRAM_VERIFY_TOKEN` | Instagram webhook tasdiqlash (agar sozlamada berilmagan bo'lsa) |
| `FB_PAGE_ACCESS_TOKEN` / `PAGE_ACCESS_TOKEN` / `META_ACCESS_TOKEN` | Lead Ads ma'lumotini Graph API'dan olish |
| `META_PAGE_ACCESS_TOKEN`, `META_API_VERSION` | Instagram native (sozlamada token bo'lmasa) |
| `WAZZUP_API_KEY` | Wazzup24 (sozlamadagidan ustun) |
| `APP_URL` | Wazzup avtomatik sinxronizatsiyasi uchun webhook bazaviy manzili |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | Telegram bot (legacy rejim) |
| `WEBHOOK_SECRET_TOKEN`, `YUBORAMAN_SECRET_TOKEN` | Faqat eski o'rnatmalar uchun (tenant 1 ga legacy token). Yangi o'rnatmalarda bo'sh qoldiring |
| `TELEPHONY_PROVIDER`, `TELEPHONY_API_URL`, `TELEPHONY_API_KEY`, `TELEPHONY_API_SECRET`, `TELEPHONY_WEBHOOK_SECRET`, `TELEPHONY_VERIFY_SIGNATURE`, `TELEPHONY_SIP_*`, `TELEPHONY_DEFAULT_EXTENSION` | ATS (korxona sozlamasi bo'lmasa zaxira) |
| `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY` | AI (korxona sozlamasidagi kalit ustun; Groq faqat env) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web Push (bo'lmasa har restart'da vaqtinchalik juftlik — obunalar ishlamay qoladi) |
| `CORS_ORIGINS` | Frontend boshqa domenda bo'lsa |
| `HEALTH_TOKEN` | `/ready` batafsil javobi uchun (`X-Health-Token`) |

**Ixtiyoriy / xavfli (production'da yoqmang):** `SESSION_ABSOLUTE_HOURS` (12), `SESSION_MAX_AGE_MS`
(8 soat), `SESSION_STORE=memory`, `ALLOW_INSECURE_TLS`, `DEMO_SIMULATION`, `LOG_RAW_PAYLOADS`,
`ALLOW_DEMO_SEED`, `ALLOW_RESTORE`, `FORCE_ADMIN_RESET`, `DEFAULT_ADMIN2_*`, `DB_POOL_SIZE`, `DB_POOL_TIMEOUT`.
Namuna: `.env.example`.

Sir yaratish: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

### 13.2 Sirlarni almashtirish (rotation)

| Sir | Tartib | Ta'siri |
|---|---|---|
| `SESSION_SECRET` | Railway'da yangi qiymat → redeploy | **Barcha** foydalanuvchilar chiqib ketadi (cookie imzosi va WebSocket tekshiruvi bekor bo'ladi). Yangi login talab qilinadi |
| `JWT_SECRET` | Yangi qiymat → redeploy → `node generate-api-token.js <admin-email> 30d` bilan yangi tokenlar | Barcha API (Bearer) tokenlar bekor. Brauzer sessiyalariga ta'sir qilmaydi |
| Bitta API token | Token egasi (admin) parolini almashtiradi | Shu adminning barcha tokenlari va sessiyalari bekor |
| Webhook token | Integratsiyalar → "Tokenni yangilash" (yoki `POST /api/settings/webhook-token/rotate`) → yangi URL'ni **har bir** provayderda (Yuboraman/Make, Meta, Wazzup, Umnico, ATS, 1C, Telegram `setWebhook`) yangilang | Eski URL darhol 401; yangilanmagan integratsiyalar lead/xabar qabul qilmaydi |
| `APP_SECRET`, Meta tokenlari | Meta App Dashboard'da almashtiring → env → redeploy | Almashtirish oralig'idagi webhook'lar imzo xatosi bilan rad etiladi |
| Integratsiya kalitlari (Wazzup, Umnico, ATS, Moizvonki, AI) | Avval provayder kabinetida yangi kalit → Integratsiyalar sahifasida saqlash → provayderda eski kalitni bekor qilish | Saqlash va bekor qilish oralig'ida uzilish yo'q |
| Telegram userbot sessiyasi | Integratsiyalar → "Uzish" (`POST /api/telegram/disconnect`), Telegram ilovasida "Active sessions" dan ham chiqarish → qayta ulash | Sessiya satri sizgan bo'lsa, Telegram tomonida bekor qilish **shart** |
| `BACKUP_ENCRYPTION_KEY` | Yangi kalit → redeploy → yangi zaxira | Eski zaxiralar faqat eski kalit bilan ochiladi — eski kalitni saqlash muddati tugaguncha arxivlang |
| `VAPID_*` | Yangi juftlik → redeploy | Foydalanuvchilar push'ga qayta obuna bo'lishi kerak |
| DB parol | Railway Postgres → yangi parol → `DATABASE_URL`/`DIRECT_URL` | Redeploy |

### 13.3 Hodisa (incident) bo'yicha qadamlar

1. **Aniqlash va qayd:** vaqt, belgilar (`audit_logs`: `LOGIN_FAILED/BLOCKED`, `AI_INJECTION_BLOCKED`,
   `WEBHOOK_TOKEN_ROTATED`, `BACKUP_DOWNLOADED`; `error_logs`; Railway loglari; Diagnostika sahifasi).
2. **Cheklash:**
   - shubhali xodim: Sozlamalar → xodim → nofaol (`isActive=false`) — keyingi so'rovda sessiya va
     API tokenlar ishlamaydi; ochiq WebSocket ulanishini to'liq uzish uchun `SESSION_SECRET` rotatsiyasi;
   - integratsiya tokeni sizgan: webhook token rotatsiyasi (13.2);
   - integratsiya kaliti sizgan: provayder kabinetida bekor qilish;
   - Telegram sessiyasi sizgan: "Uzish" + Telegram'da barcha sessiyalarni tugatish;
   - keng ko'lamli kompromat: `SESSION_SECRET` va `JWT_SECRET` rotatsiyasi, barcha admin parollari.
3. **Dalillarni saqlash:** `audit_logs`, `error_logs`, `user_session_logs` eksporti va Railway
   loglarini o'zgartirishdan oldin nusxalang; shifrlangan zaxira yarating.
4. **Bartaraf etish va tiklash:** tuzatish → `npm test` → deploy. Ma'lumot buzilgan bo'lsa —
   10-bo'lim bo'yicha tiklash.
5. **Xabardor qilish:** kompaniya rahbariyati; shaxsga doir ma'lumot sizgan bo'lsa — qonunchilik
   bo'yicha majburiyatlarni yuristlar bilan aniqlang (`DATA-INVENTORY.md`).
6. **Tahlil:** sabab, vaqt chizig'i, takrorlanmaslik choralari; `docs/audit/FINDINGS.md` ga yozing.

### 13.4 Admin parolini tiklash

Server konsolida (Railway shell yoki lokal, `DATABASE_URL` production bazaga):

```bash
node reset-password.js <email> '<yangi_parol>'
```

- Parol kamida 8 belgi bo'lishi kerak; UI siyosatiga (katta harf, raqam, maxsus belgi) mos parol tanlang.
- Parol buyruq satri argumenti sifatida uzatiladi — shell tarixidan o'chiring
  (masalan, buyruq oldidan bo'sh joy + `HISTCONTROL=ignorespace`).
- Bcrypt hash o'zgargani uchun shu foydalanuvchining barcha sessiyalari va API tokenlari bekor bo'ladi.
- Muqobil: `FORCE_ADMIN_RESET=true` + `DEFAULT_ADMIN_PASSWORD` (+ `DEFAULT_ADMIN_EMAIL`) → redeploy →
  o'zgaruvchini darhol olib tashlash. Bu akkauntni `admin` + platforma egasi qiladi.

### 13.5 Testlar

```bash
npm test          # node tests/run_all.js
```

`.env` da ishlaydigan `DATABASE_URL` (PostgreSQL) va `JWT_SECRET` kerak. Xavfsizlik testlari
(`tests/accessControl.test.js`, `tests/accessControl2.test.js`, `tests/ssrf.test.js`) serverni alohida
portda (`3097` va b.) `NODE_ENV=development` bilan ishga tushiradi, test ma'lumotini alohida
tenantda yaratadi va oxirida o'chiradi. Har bir tarifni tekshirish uchun `EDITION` qiymatini
o'zgartirib qayta ishga tushiring (yoki sync qilingan Basic/Pro repolarida). Production bazada
ishga tushirmang. Dalillar: `docs/audit/evidence/`.

### 13.6 Tarif nusxalarini yangilash

```bash
node scripts/sync-edition.js <basic-repo-papkasi> basic [--dry-run]
node scripts/sync-edition.js <pro-repo-papkasi> pro
```

Skript manbada commit qilinmagan o'zgarish bo'lsa ishlamaydi; nishonda `README.md`, `.env`,
`.git`, `node_modules`, `backups`, `public/uploads` ga tegmaydi. Xavfsizlik tuzatishi faqat shu
repoda yoziladi va uchala tarifga sync orqali yetkaziladi.

### 13.7 Deploy eslatmalari

- `Procfile`/`prestart`: `scripts/migrate-deploy.js` → `prisma migrate deploy` — faqat
  `prisma/migrations/` dagi commit qilingan migratsiyalar qo'llanadi, `db push
  --accept-data-loss` endi hech qayerda yo'q (2026-10-21, audit O-01). Sxema
  o'zgarishini deploy'dan oldin sinov bazasida tekshiring va shifrlangan zaxira oling.
- Production'da `ALLOW_DEMO_SEED`, `DEMO_SIMULATION`, `LOG_RAW_PAYLOADS`, `ALLOW_INSECURE_TLS`,
  `SESSION_STORE=memory` o'rnatilmaganini tekshiring.
- Ishchi papkada qolgan eski ochiq zaxiralarni (`backups/*.json`) o'chiring va ulardagi kalitlarni
  almashtiring (`docs/audit/evidence/SCANS.md`).

---

## 14. Zaifliklar haqida xabar berish (responsible disclosure)

Zaiflik topsangiz, iltimos, **ochiq** issue yoki ijtimoiy tarmoqda e'lon qilmang. Xabarni yuboring:

**[XAVFSIZLIK@KOMPANIYA.UZ]**

Xabarda: ta'sirlangan URL/marshrut, takrorlash qadamlari, kutilgan va haqiqiy natija, ta'sir
bahosi, aloqa ma'lumotingiz. Biz 3 ish kuni ichida qabul qilganimizni tasdiqlaymiz va tuzatish
rejasini yozma ravishda kelishamiz. Sinov faqat sizga ruxsat berilgan muhitda o'tkazilishi,
haqiqiy mijoz ma'lumotlariga kirmasligi, xizmat ko'rsatishni buzmasligi (DoS) va ijtimoiy
muhandislikni qo'llamasligi kerak.

> Egasi uchun: yuqoridagi manzil va javob muddatini o'z kompaniyangiz ma'lumotlari bilan almashtiring.
