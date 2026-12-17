# Selo CRM — Arxitektura, joylashtirish va ishonch chegaralari

Hujjat tashqi auditor uchun. Barcha tavsiflar `src/` dagi joriy kodga asoslangan.
Xavfsizlik mexanizmlari tafsiloti — [`SECURITY.md`](../../SECURITY.md); tahdidlar —
[`THREAT-MODEL.md`](THREAT-MODEL.md); ma'lumotlar — [`DATA-INVENTORY.md`](DATA-INVENTORY.md);
topilmalar — [`FINDINGS.md`](FINDINGS.md).

## 1. Texnologiya steki

| Qatlam | Texnologiya |
|---|---|
| Runtime | Node.js 20.x (`package.json` `engines`), jarayon vaqt zonasi `Asia/Tashkent` |
| Web | Express 4, EJS server-side render, `public/js` (vanilla JS), Service Worker (`/sw.js`) |
| Real vaqt | `ws` 8 — HTTP server bilan bir portda WebSocket |
| Ma'lumot | PostgreSQL; Prisma 5 (ORM), `pg` pool (faqat sessiya store, `max: 2`) |
| Sessiya | `express-session` + `connect-pg-simple` (`session` jadvali) |
| Xavfsizlik | `helmet` 7, `cors`, `hpp`, o'z CSRF middleware, o'z rate limiter, `bcryptjs`, `jsonwebtoken` |
| Fayl/parse | `multer` 2 (memory), `xlsx` 0.20.3 (SheetJS CDN), `fast-xml-parser` (1C) |
| Integratsiya | `telegram` (gramjs, MTProto), `web-push`, global `fetch` |

## 2. Tarif modeli

Tarif **tenant darajasida** — `Tenant.plan` (`basic | pro | premium | selo`). Har so'rovda
`src/middleware/tenant.js` (`resolveTenant`: sessiya yoki Bearer JWT → `user.tenantId`, qisqa TTL kesh,
`TENANT_CACHE_TTL_MS`) korxonani aniqlab `req.tenant` va AsyncLocalStorage kontekstiga qo'yadi;
`edition.hasModule(name[, tenant])`, `requireModule(name)` va `res.locals.hasModule` shu tarifga qaraydi.
`src/config/edition.js` dagi `const EDITION` (kodga yozilgan) — **build tarifi, faqat zaxira**:
tarifi noma'lum (`legacy`) tenantlar `initDb.ensureTenantPlans()` orqali shu qiymatni oladi, so'rov
kontekstisiz joylar (fon vazifalari, ishga tushish) shunga qaraydi. Matritsa bitta:

| Tarif | Modullar |
|---|---|
| `basic` (Boshlang'ich) | dashboard, deals, clients, tasks, nasiya, settings, integrations (integratsiya: faqat Yuboraman) |
| `pro` (Standart) | + instagram, telegram, telephony, warehouse, expenses (integratsiya: + Telegram, Instagram, telefoniya, Wazzup, Umnico, 1C) |
| `premium` | + ai, telephonyAi, kpi, trello, extras (integratsiya: + AI) |

`requireModule(name)` (marshrut, sahifa va modul sozlamalarida) tarifda yo'q modul uchun 404.
Basic/Pro repolari `scripts/sync-edition.js` bilan shu repodan yasaladi (faqat `EDITION` qatori farq qiladi);
skript `Tenant.plan`ga tegmaydi — bitta korxonali o'rnatmada yagona tenant build tarifini oladi.
Fon vazifalari ham modul bo'yicha yoqiladi (masalan, telefoniya bo'lmasa Moizvonki poller ishlamaydi) —
ular build tarifiga qaraydi.

**O'z-o'zidan ro'yxatdan o'tish (SaaS):** `GET /register` → `POST /api/auth/register`
(`src/services/registration.js`, bitta tranzaksiya): Tenant (`plan='pro'`, `trialEndsAt=+14 kun`,
`isDemo`), CompanySettings, admin, standart voronka (`stageKinds.defaultStagesFor(plan)`), ixtiyoriy
namuna ma'lumotlar (`src/services/demoSeed.js`), avtomatik kirish. Himoya: IP rate limit, honeypot,
parol siyosati, CSRF; kirgan foydalanuvchi qayta ro'yxatdan o'ta olmaydi. Sinov tugagach
`src/middleware/trial.js` har qanday yo'ldagi POST/PUT/PATCH/DELETE (`/api/*` ham, `/plans/api` ham) → **402**
(`TRIAL_EXPIRED`); GET, sahifalar, login/logout va Sozlamalar → Tarif ochiq qoladi.

**Lokal baza ogohlantirishi:** `~/Downloads` da bir nechta eski Selo nusxasi (`SELO-TARIFLARI-OXIRGI-VERSIYA`,
`DESCO-Premium-main`, `SELO-cleanup-wt`) xuddi shu `selo_premium_toza` bazasiga ulangan va ularning
`scripts/prisma-generate.js`i `npm install`/`npm start` da shartsiz `prisma db push --accept-data-loss` qiladi —
bu shu repo migratsiyalarini (ustun/jadval) jimgina qaytarib yuboradi. Eski nusxani ishga tushirishdan oldin
uning `.env` dagi `DATABASE_URL`ini alohida bazaga o'zgartiring.
Testlar: `tests/saas-registration.test.js`.

## 3. Joylashtirish topologiyasi

- Har bir mijoz kompaniyasi = alohida Railway loyihasi: bitta Node xizmati (bitta replika),
  bitta PostgreSQL, ixtiyoriy bitta persistent Volume (`PERSISTENT_DATA_DIR`, odatda `/data`).
- TLS Railway edge'da tugaydi; ilova `trust proxy 1` bilan `X-Forwarded-*` dan IP va protokolni oladi
  (faqat production).
- Ishga tushish: `Procfile` → `node scripts/migrate-deploy.js` (`prisma migrate deploy`;
  tarixsiz eski bazada avval `0_init` baseline avtomatik belgilanadi) → `node src/server.js`. Server avval portni ochadi,
  keyin fonda `initializeDatabase()` (default tenant, migratsiyalar, `audit_logs`, default admin) va
  fon vazifalarini boshlaydi.
- Volume tuzilishi: `/data/uploads` (chat media, ildizda), `/data/uploads/tasks` (vazifa ilovalari),
  `/data/backups` (shifrlangan kunlik zaxira). Volume bo'lmasa `public/uploads` va `./backups`
  (vaqtinchalik konteyner diski).
- Kodda `tenantId` bo'yicha ajratish bor; bitta o'rnatmada odatda bitta tenant (`id = 1`) va
  birinchi admin — platforma egasi.

### 3.1 Jarayon ichidagi fon vazifalari

| Vazifa | Davr | Manba |
|---|---|---|
| `/uploads` ildizidagi 15 kundan eski fayllarni o'chirish | ishga tushishda + 24 soat | `src/startup/backgroundJobs.js` |
| Wazzup webhook/foydalanuvchilar sinxronizatsiyasi (instagram/telegram moduli bo'lsa) | ishga tushishda + 12 soat | o'sha |
| O'qilmagan hisoblagichlarni tuzatish | 12 soat | o'sha |
| Ma'lumot yaxlitligi tekshiruvi → `error_logs` | 2 daq keyin + 6 soat | o'sha, `src/services/integrity.js` |
| `error_logs` 30 kundan eskisini o'chirish | 24 soat | `src/services/errorLog.js` |
| Kunlik shifrlangan zaxira (14 tasi saqlanadi) | 24 soat | `src/services/backupService.js` |
| Vazifa eslatmalari (Web Push) | 60 soniya | `src/services/pushService.js` |
| Moizvonki qo'ng'iroqlarini so'rash (telephony moduli) | 60 soniya | `src/services/telephony/moizvonkiPoller.js` |
| Rate-limit / login urinishlari xotirasini tozalash | 5 daqiqa | `src/middleware/security.js`, `src/routes/auth.js` |

## 4. Komponentlar va ishonch chegaralari

```mermaid
flowchart LR
  subgraph Z0["Internet - ishonchsiz"]
    U["Xodim brauzeri<br/>admin / manager / operator"]
    A["Anonim foydalanuvchi / bot"]
    LP["Lead manbalari<br/>Yuboraman, Make/Zapier"]
    META["Meta<br/>Lead Ads, Instagram"]
    WZ["Wazzup24 / Umnico"]
    TGB["Telegram Bot API"]
    PBX["IP-telefoniya<br/>OnlinePBX, Sipuni, Zadarma,<br/>Mango, Asterisk, generic"]
    ONEC["1C CommerceML"]
    REC["Qo'ng'iroq yozuvi URL<br/>(provayder xosti)"]
  end

  subgraph Z1["Railway edge - TLS"]
    EDGE["Reverse proxy"]
  end

  subgraph Z2["Ilova jarayoni - ishonchli"]
    MW["Express middleware<br/>helmet, CORS, body limit, hpp,<br/>session, CSRF, rate limit"]
    UI["EJS sahifalar<br/>requireAuth"]
    API["/api/* - protect<br/>role / section / permission / egalik"]
    WH["Webhook marshrutlari<br/>tenant webhookToken, HMAC"]
    WS["WebSocket server<br/>signed cookie + store + Origin"]
    UP["/uploads statik"]
    JOBS["Fon vazifalari"]
    SF["safeFetch<br/>SSRF guard"]
  end

  subgraph Z3["Ma'lumot qatlami - hosting"]
    PG[("PostgreSQL<br/>biznes ma'lumot, session,<br/>audit_logs, error_logs,<br/>integratsiya sirlari")]
    VOL[("Volume /data<br/>uploads, backups")]
  end

  subgraph Z4["Tashqi API'lar - chiquvchi"]
    AI["AI provayderlar<br/>Gemini, DeepSeek, OpenAI,<br/>xAI, Anthropic, Groq"]
    GRAPH["Meta Graph API"]
    WZAPI["Wazzup / Umnico API"]
    MTP["Telegram MTProto<br/>(userbot sessiyasi)"]
    PBXAPI["ATS API, Moizvonki"]
    PUSH["Web Push xizmatlari<br/>FCM, Mozilla, Apple, WNS"]
  end

  U --> EDGE
  A --> EDGE
  LP --> EDGE
  META --> EDGE
  WZ --> EDGE
  TGB --> EDGE
  PBX --> EDGE
  ONEC --> EDGE
  EDGE --> MW
  MW --> UI
  MW --> API
  MW --> WH
  EDGE --> WS
  EDGE --> UP
  UI --> PG
  API --> PG
  WH --> PG
  WS --> PG
  UP --> VOL
  API --> VOL
  JOBS --> PG
  JOBS --> VOL
  API --> AI
  WH --> AI
  API --> GRAPH
  WH --> GRAPH
  API --> WZAPI
  JOBS --> WZAPI
  API --> MTP
  API --> PBXAPI
  JOBS --> PBXAPI
  API --> PUSH
  JOBS --> PUSH
  WH --> SF
  SF --> REC
  WZ -. "chat media yuklab oladi" .-> UP
```

Ishonch chegaralari (TB) — `THREAT-MODEL.md` shu raqamlardan foydalanadi:

| TB | Chegara | Nazorat |
|---|---|---|
| TB1 | Internet ↔ ilova (brauzer: sahifalar, `/api`) | TLS (edge), sessiya cookie yoki Bearer JWT, CSRF, CORS, CSP, rate limit |
| TB2 | Internet ↔ webhook endpoint'lari (integratsiya provayderlari) | URL'dagi tenant token, Meta HMAC + IP allow-list, ixtiyoriy telefoniya sir |
| TB3 | Ilova ↔ tashqi API'lar (chiquvchi) | Provayder kalitlari (sarlavhada), `safeFetch` (webhook'dan kelgan URL), push host allow-list |
| TB4 | Ilova ↔ PostgreSQL / Volume (hosting operatori) | Railway kirish nazorati, DB TLS, zaxira shifrlash; at-rest sir shifrlash yo'q |
| TB5 | Brauzer ↔ WebSocket | Origin tekshiruvi, imzolangan sessiya cookie, store'dan sessiya, tenant + sdelka egaligi filtri |
| TB6 | Kompaniya ichidagi rollar (operator → manager → admin → platforma egasi) | `requireRole`, `requireSection`, `requirePermission`, `dealAccess` |
| TB7 | Server konsoli (Railway shell, skriptlar) | Hosting akkaunti; xavfli skriptlar `_guard.js`, `ALLOW_RESTORE` |

## 5. Tashqi kirish nuqtalari (entry points)

Har bir kategoriya va uning autentifikatsiya mexanizmi. To'liq marshrut ro'yxati —
`src/server.js` va `src/routes/*.js` (eslatma: `RBAC-MATRIX.md` qisman audit oldidagi holatni aks ettiradi).

| # | Kategoriya | Yo'llar | Autentifikatsiya | Qo'shimcha nazorat |
|---|---|---|---|---|
| E1 | Ommaviy sahifalar | `GET /login`, `/signup`, `/register` (redirect), `/privacy`, `/terms`, `/cookies`, `/data-deletion`, `/contact`, `/about`, statik `public/*`, `/sw.js`, `/favicon.*` | Yo'q | CSP, Helmet sarlavhalari |
| E2 | Ommaviy auth API | `POST /api/auth/login`, `GET /api/auth/captcha`, `POST /api/auth/signup` (doim 403), `GET /api/auth/logout` (redirect), `POST /api/auth/logout` | Yo'q (login — parol + captcha) | Rate limit 20/30/10 daq; brute-force lockout; CSRF login/captcha'dan tashqari |
| E3 | Sessiyali UI sahifalar | `/`, `/deals`, `/clients`, `/tasks`, `/kanban`, `/trello`, `/nasiya*`, `/instagram`, `/telegram`, `/telephony`, `/ai`, `/warehouse`, `/expenses`, `/kpi`, `/extra/*`, `/plans`, `/settings`, `/integrations`, `/design-system` | `requireAuth` (sessiya, DB'dan qayta tekshiruv, mutlaq muddat, fail-closed 503) | `requireModule`, `requireRole`, `requireSection` |
| E4 | Sessiyali API | `/api/*` (webhook'lardan tashqari) | `protect`: sessiya cookie **yoki** Bearer JWT | CSRF (sessiya bilan), `requireRole/Section/Permission`, egalik, `requireModule`, 600/daq |
| E5 | Bearer API | E4 bilan bir xil marshrutlar | `Authorization: Bearer <JWT>` — HS256, `pv` majburiy, faqat admin uchun chiqariladi | Sessiya cookie bo'lmasa CSRF qo'llanmaydi |
| E6 | Lead webhook'lari | `POST /api/webhook(s)/lead/:token?`, `POST /api/webhook(s)/yuboraman/:token?` | Tenant `webhookToken` (sarlavha, `?token=` yoki yo'l); legacy env token → tenant 1 | Global 600/daq; 15 MB tana |
| E7 | Meta Lead Ads | `GET /api/webhook(s)/:token?` (verify), `POST /api/webhook(s)/:token?` | Verify: `VERIFY_TOKEN`. POST: HMAC `X-Hub-Signature-256` (`APP_SECRET`, production'da majburiy) + tenant token | Meta IP allow-list (production), 100/daq |
| E8 | Telegram bot | `POST /api/webhook(s)/telegram/:token?` | Tenant token (yo'l/`?token=`) yoki legacy `TELEGRAM_WEBHOOK_SECRET` sarlavhasi | `requireModule('telegram')` |
| E9 | Instagram / Wazzup | `GET/POST /api/instagram/webhook/:token?` | Tenant token (yoki legacy `WEBHOOK_SECRET_TOKEN`); Meta native tanasi uchun HMAC ham | Token'siz bo'sh/ping so'rovga `200 OK` |
| E10 | Umnico | `POST /api/umnico/webhook/:token`, `GET /api/umnico/webhook/:token?` | Tenant token | `requireModule('instagram')` |
| E11 | IP-telefoniya | `POST /api/telephony/webhook/:token?` | Tenant token (yoki legacy); ixtiyoriy umumiy sir (`TELEPHONY_VERIFY_SIGNATURE`) | Tenant bo'yicha idempotentlik; javobda ma'lumot yo'q |
| E12 | 1C CommerceML | `ALL /api/1c/:token?type=catalog&mode=checkauth|init|file|import` | Tenant token | 60/daq, `text/plain`, 25 MB XML |
| E13 | WebSocket | HTTP Upgrade (istalgan yo'l, server porti) | Imzolangan `__selo_sid` cookie + store'da sessiya; `Origin` = o'z host yoki CORS ro'yxati | 64 KiB xabar; tenant + sdelka egaligi bo'yicha filtr; mijozdan kelgan xabarlar qayta ishlanmaydi |
| E14 | `/uploads` | `/uploads/<inst_|tg_>uuid.ext` | Yo'q — capability URL (UUID) | nosniff, sandbox CSP, rasm/audio/video/PDF'dan boshqasi majburiy yuklab olish |
| E14b | `/uploads/tasks` | `/uploads/tasks/task_<uuid>.ext` | Sessiya + fayl o'z tenantining vazifasiga tegishli | o'sha sarlavhalar |
| E15 | Health | `GET /health`, `GET /ready` | Yo'q; `/ready` batafsil javobi `X-Health-Token` = `HEALTH_TOKEN` bilan | Ommaviy javob faqat `{status}` |

## 6. Ma'lumot oqimlari

### 6.1 Kiruvchi lead webhook → sdelka → WebSocket

```mermaid
sequenceDiagram
  autonumber
  participant P as Lead provayder (Yuboraman / Make)
  participant E as Railway edge
  participant X as Express middleware
  participant W as webhook.js verifyYuboramanToken
  participant L as leadService.handleUniversalLead
  participant DB as PostgreSQL
  participant PS as pushService
  participant WS as WebSocket broadcast
  participant B as Xodim brauzerlari

  P->>E: POST /api/webhook/yuboraman/{token} (JSON)
  E->>X: HTTP
  X->>X: helmet, CORS, JSON 15 MB, hpp, session (cookie yo'q), request-id
  X->>X: rate limit /api 600/daq, resolveTenant, CSRF (istisno)
  X->>W: marshrut
  W->>DB: tenant.findUnique(webhookToken)
  alt token topilmadi va legacy env mos emas
    W-->>P: 401 Invalid or missing webhook token
  end
  W->>L: source=yuboraman, body, tenantId
  L->>L: parse (fuzzy maydonlar), test/dry-run aniqlash, spam filtri
  L->>L: telefonni normallashtirish, logda faqat niqoblangan qiymat
  L->>DB: dublikat tekshiruvi (leadId, 5 daqiqa oynasi)
  alt dublikat
    L-->>P: 409 duplicate
  end
  L->>DB: tranzaksiya: client upsert (tenantId+telefon), deal (default pipeline/stage), activity
  L->>PS: sendPushToRole(admin, tenantId) - ism, telefon, mahsulot
  L->>DB: deal + client + manager + stage o'qish
  L->>WS: broadcast(type=deal_created, deal, tenantId)
  WS->>WS: har bir socket: authenticated? tenantId mos? canAccessDeal(deal, userId, role)?
  WS-->>B: faqat ruxsati bor xodimlarga JSON
  W->>DB: audit_logs LEAD_RECEIVED_YUBORAMAN (IP)
  W-->>P: 200 {success, dealId, clientId}
```

Meta Lead Ads oqimi farqi: avval IP allow-list → rate limit → HMAC; **javob (200) darhol** yuboriladi,
keyin tenant token tekshiriladi, `leadgen_id` bo'yicha Graph API'dan (`access_token` env'dan)
`field_data` olinadi, so'ng xuddi shu client/deal/broadcast zanjiri.

### 6.2 Login

```mermaid
sequenceDiagram
  autonumber
  participant B as Brauzer
  participant S as Server (server.js / auth.js)
  participant SS as Session store (Postgres)
  participant DB as User / Tenant jadvallari
  participant AL as audit_logs

  B->>S: GET /login
  S->>SS: anonim sessiya: captchaAnswer, captchaExpires (10 daq)
  S-->>B: login sahifasi + Set-Cookie __selo_sid (HttpOnly, Secure, Lax) + XSRF-TOKEN
  B->>S: POST /api/auth/login {email, password, captchaAnswer}
  S->>S: rate limit 20/daq; turi va uzunligi tekshiruvi
  S->>SS: captcha javobini o'qish va darhol o'chirish (bir martalik)
  alt captcha xato / yo'q / muddati o'tgan
    S->>AL: LOGIN_BLOCKED
    S-->>B: 400
  end
  S->>S: lockout tekshiruvi (email+IP 5/15 daq, email 30/15 daq)
  alt bloklangan
    S->>AL: LOGIN_BLOCKED
    S-->>B: 429 retryAfter
  end
  S->>DB: user.findUnique(email)
  S->>S: bcrypt.compare (user bo'lmasa dummy hash)
  alt noto'g'ri
    S->>S: hisoblagichlarni oshirish
    S->>AL: LOGIN_FAILED
    S-->>B: 401 (bir xil matn)
  end
  S->>DB: isActive, tenant.status != suspended
  S->>SS: session.regenerate() - yangi sid
  S->>SS: userId, passwordHash, user, loginAt, yangi csrfToken
  S->>SS: session.save()
  S->>AL: LOGIN_SUCCESS (IP)
  S-->>B: 200 user + yangi __selo_sid + yangi XSRF-TOKEN
  Note over B,S: Keyingi har so'rov: mutlaq muddat (12 soat), DB'dan user qayta o'qish,<br/>passwordHash taqqoslash, isActive va tenant holati (requireAuth / protect)
```

### 6.3 Boshqa asosiy oqimlar (qisqa)

| Oqim | Yo'nalish | Izoh |
|---|---|---|
| Instagram (Wazzup) kiruvchi xabar | Wazzup → `/api/instagram/webhook/:token` → `InstagramMessage`, `Client` → WS `instagram_message` | Ixtiyoriy AI auto-javob (Premium, `instagramAiEnabled`): suhbat tarixi → Gemini → javob mijozga yuboriladi |
| Instagram chiquvchi | Brauzer → `POST /api/instagram/messages` (`instagram.send`) → Wazzup API yoki Graph API `/me/messages` | Ilova fayli `UPLOADS_DIR` ga yoziladi, URL Wazzup/Meta'ga uzatiladi |
| Umnico | Kiruvchi webhook; chiquvchi `POST /api/umnico/send` → `api.umnico.com` | |
| Telegram userbot | Admin `send-code`/`verify-code` → gramjs → `CompanySettings.telegramSessionString` | Sessiya AI vositasi `search_telegram_drivers` (Telegram global qidiruv) da ishlatiladi |
| Qo'ng'iroq | ATS webhook → adapter normallashtirish → `CallLog` (tenantId+callId) → WS `incoming_call`/`call_updated` → (Premium) `safeFetch(recordingUrl)` → Gemini (audio base64) → transkript/baho | Moizvonki: so'rov (poll) |
| 1C | 1C → `/api/1c/:token` → CommerceML XML → mahsulot/qoldiq | Faqat 1C → CRM yo'nalishi |
| AI chat | Brauzer → `POST /api/ai/chat` (`ai.use`) → provayderlar zanjiri (DeepSeek, xAI, OpenAI, Groq tool-calling; Claude, Gemini — vositasiz) | Vositalar ruxsat va egalik bilan tekshiriladi |
| Web Push | Server → brauzer push xizmati (VAPID, shifrlangan payload) | Obuna endpoint'i faqat rasmiy push hostlari |
| Zaxira | Fon vazifasi → `BACKUPS_DIR` (AES-256-GCM) → platforma egasi yuklab oladi | |

## 7. Ma'lum arxitektura cheklovlari

- Bitta replika: rate limit, login lockout, Telegram login jarayonlari, telefoniya idempotentlik keshi
  jarayon xotirasida. Gorizontal masshtablashda umumiy store kerak bo'ladi.
- WebSocket ulanishi faqat ochilishda autentifikatsiya qilinadi; logout, bloklash yoki mutlaq muddat
  tugashi ochiq socketni uzmaydi.
- `/api/telegram` ga ikki router (`telegram.js`, keyin `telegramChat.js`) bir xil yo'llar bilan ulangan —
  birinchisi javob beradi (qarang `THREAT-MODEL.md`, R-17).
- Sxema `prisma/migrations/` + `prisma migrate deploy` bilan boshqariladi (2026-10-21 dan;
  ilgari har ishga tushishda `prisma db push --accept-data-loss` edi).
