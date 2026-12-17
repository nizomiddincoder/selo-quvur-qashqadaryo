# Selo CRM — Tahdidlar modeli (STRIDE)

Asos: [`ARCHITECTURE.md`](ARCHITECTURE.md) dagi ishonch chegaralari (TB1–TB7) va kirish nuqtalari
(E1–E15). Mexanizmlar tafsiloti — [`SECURITY.md`](../../SECURITY.md). Audit topilmalari va
ularning commit'lari — [`FINDINGS.md`](FINDINGS.md). Qoldiq risklar `R-xx` raqamlari bilan
oxirgi bo'limda; ular kodga qarab tekshirilgan (fayl va satr konteksti ko'rsatilgan).

STRIDE: **S** — soxtalashtirish (spoofing), **T** — o'zgartirish (tampering), **R** — inkor
(repudiation), **I** — ma'lumot oshkor bo'lishi, **D** — xizmatni rad etish, **E** — huquqni oshirish.

## 1. Aktorlar

| ID | Aktor | Imkoniyati | Ishonch |
|---|---|---|---|
| A1 | Anonim internet foydalanuvchisi / bot | E1, E2, E15, webhook URL'larini taxmin qilish, `/uploads` URL'lari | Yo'q |
| A2 | Lead formasi / Instagram / Telegram'dagi yovuz niyatli mijoz | Ism, telefon, xabar matni, fayl, Instagram profil nomi orqali CRM'ga matn kiritadi (xodim brauzerida va AI promptida ko'rinadi) | Yo'q (kontent ishonchsiz) |
| A3 | Operator | O'ziga berilgan bo'lim/amallar; egalik qoidasi doirasidagi sdelkalar | Past |
| A4 | Manager | Cheklov yozilmagan bo'lsa barcha bo'limlar; egalik qoidasi | O'rta |
| A5 | Kompaniya admini | O'z kompaniyasida to'liq: xodimlar, ruxsatlar, integratsiya sirlari (yozish), webhook token | Yuqori |
| A6 | Buzilgan integratsiya provayderi (Wazzup, Umnico, ATS, Make, 1C, Meta ilovasi) yoki uning tokeni sizgan | Shu tenant webhook'lariga ixtiyoriy payload; `recordingUrl` kabi URL'lar; chiquvchi so'rovlarimizni ko'radi | Qisman (o'z kanali doirasida) |
| A7 | Hosting operatori (Railway, Postgres provayderi) yoki hosting akkaunti egallangan | DB, Volume, env o'zgaruvchilar, loglar, konsol | To'liq (texnik jihatdan) |
| A8 | Platforma egasi | Admin + zaxiralarni yuklab olish | Yuqori |

## 2. Himoyalanadigan aktivlar

| ID | Aktiv | Nima uchun muhim |
|---|---|---|
| AS1 | Mijoz shaxsiy ma'lumotlari: ism, telefon(lar), manzil, email, izohlar | Shaxsga doir ma'lumot; tijorat siri |
| AS2 | Moliyaviy ma'lumot: sdelka summasi, nasiya jadvali, qarzdorlik, tan narx, xarajatlar | Tijorat siri, qarz undirish |
| AS3 | Chat yozishmalari va media (Instagram, Telegram) | Shaxsiy kommunikatsiya |
| AS4 | Qo'ng'iroq yozuvlari URL'lari, transkript, AI xulosa va ball | Shaxsiy kommunikatsiya; operator KPI/oylik |
| AS5 | Xodim akkauntlari: parol hash, sessiyalar, API tokenlar | Tizimga kirish |
| AS6 | Integratsiya sirlari: Telegram userbot sessiyasi, Meta/Wazzup/Umnico tokenlari, ATS va AI kalitlari | Telegram akkauntini to'liq egallash, pullik API'lar |
| AS7 | Tenant `webhookToken` | Soxta lead/xabar/qo'ng'iroq kiritish |
| AS8 | `SESSION_SECRET`, `JWT_SECRET`, `APP_SECRET`, `BACKUP_ENCRYPTION_KEY`, VAPID kalit | Barcha autentifikatsiya va zaxiralar |
| AS9 | Zaxira fayllari | Butun baza nusxasi |
| AS10 | KPI/oylik va bosqich (won/lost) ma'lumotining yaxlitligi | Ish haqi hisobi |
| AS11 | Audit va xato jurnallari | Tergov va inkor qilmaslik |

## 3. STRIDE — ishonch chegaralari va kirish nuqtalari bo'yicha

### TB1 / E1–E5 — Brauzer ↔ ilova

| STRIDE | Tahdid | Amalga oshirilgan nazorat (fayl) | Qoldiq |
|---|---|---|---|
| S | Parolni taxmin qilish, credential stuffing | Har doim captcha, email+IP 5/15 daq va email 30/15 daq lockout, login 20/daq, bcrypt 12 (`src/routes/auth.js`) | R-05, R-12 |
| S | Foydalanuvchi mavjudligini aniqlash | Dummy hash, bir xil 401 (`auth.js`) | — |
| S | Session fixation / o'g'irlash | `regenerate()`, HttpOnly/Secure/Lax, 12 soat mutlaq muddat (`auth.js`, `server.js`) | — |
| S | Eski/o'g'irlangan API token | HS256, `pv` (parol versiyasi) majburiy, ≤ 90 kun, DB'dan qayta tekshiruv (`src/middleware/auth.js`, `generate-api-token.js`) | Bitta tokenni alohida bekor qilib bo'lmaydi |
| T | CSRF | Sinxron token, `timingSafeEqual`, aniq istisnolar, Bearer faqat cookie'siz (`src/middleware/csrf.js`), logout faqat POST | — |
| T | Stored/reflected XSS (A2 kontenti orqali) | Kontekstga mos escape (`public/js/main.js`: `escHtml`, `jsArg`, `safeUrl`, `safeColor`, `safeClass`), `validateStyle`, ism/avatar tekshiruvi, Meta challenge `text/plain` | R-01 |
| T | Mass assignment / ruxsatsiz maydon o'zgarishi (status, managerId, createdAt) | Aniq maydon tanlash; sdelka PATCH ruxsatlari (`src/routes/deals.js`) | — |
| T | CSV formula injection | `= + - @` neytrallash (eksportlar) | — |
| R | Xodim amalni inkor qiladi | `audit_logs` (login, register, profil, AI, webhook token, zaxira), `ActivityLog`, `DealStageHistory` | R-18 |
| I | IDOR (begona sdelka, vazifa, mijoz, nasiya) | `dealAccess.js`, tenant filtri, 404 (`deals.js`, `tasks.js`, `clients.js`, `nasiya.js`, `search.js`, `ai.js`) | R-08, R-15 |
| I | Integratsiya sirlarini API/HTML orqali olish | `toSafeSettings`, `has_*` bayroqlar, integratsiyalar sahifasida niqob (`src/routes/settings.js`) | R-04 |
| I | Xato javoblarida ichki ma'lumot | Markaziy handler — 5xx'da umumiy matn + requestId; `sendServerError` (`src/utils/response.js`) | — |
| I | CORS orqali o'qish | Aniq origin moslik, credentials (`server.js`) | R-16 |
| D | Katta tana, so'rov toshqini | 1 MB / 15 MB, `/api` 600/daq, multer 5 MB | R-12 |
| E | Rol/ruxsatni oshirish | `VALID_ROLES`, noma'lum rol = ruxsatsiz, oxirgi admin himoyasi, platforma egasini faqat o'zi o'zgartiradi, ruxsatlar faqat katalogdan (`settings.js`, `auth.js`) | R-08, R-14 |
| E | Tarifdan tashqari modul | `requireModule` (marshrut va sozlamalar) | — (litsenziya nazorati) |

### TB2 / E6–E12 — Integratsiya webhook'lari

| STRIDE | Tahdid | Nazorat | Qoldiq |
|---|---|---|---|
| S | Soxta lead / xabar / qo'ng'iroq (A1, token'siz) | Tenant `webhookToken` majburiy, token'siz/noto'g'ri → 401 yoki e'tiborsiz (`webhook.js`, `instagram.js`, `umnico.js`, `telephony.js`, `oneC.js`) | R-02 |
| S | Soxta Meta hodisasi | HMAC `X-Hub-Signature-256` production'da majburiy, `timingSafeEqual`; Meta IP allow-list (`webhook.js`, `instagram.js`, `src/middleware/security.js`) | — |
| S | Soxta Telegram update | Tenant token | R-03 |
| S | Soxta ATS hodisasi | Tenant token; ixtiyoriy umumiy sir | R-10 |
| T | Boshqa tenant qo'ng'irog'ini o'zgartirish | `@@unique([tenantId, callId])`, upsert `tenantId_callId`, tenant kalitli idempotentlik (`telephonyService.js`) | — |
| T | Payload orqali stored XSS (A2/A6) | Chiqishda escape (TB1) | R-01 |
| I | Webhook javobida ma'lumot | Telefoniya `{success, duplicate}`; 1C ichki xato matnisiz | Lead webhook `dealId/clientId` qaytaradi (ichki ID) |
| I | Token loglarda | `redactPath`, `logSafe` | R-09 |
| D | Toshqin | Meta 100/daq, 1C 60/daq, global 600/daq, 15/25 MB | Lead/Wazzup/Umnico/ATS uchun alohida limit yo'q |
| E | SSRF (A6 `recordingUrl`) | `safeFetch` (`src/utils/safeFetch.js`), hangup'da URL qabul qilinmaydi | R-11 (admin sozlamasi) |

### TB3 — Ilova ↔ tashqi API'lar

| STRIDE | Tahdid | Nazorat | Qoldiq |
|---|---|---|---|
| I | AI provayderlarga mijoz PII'si | Kerakli kontekst bilan cheklangan; kalit sarlavhada | R-06 |
| T/E | Prompt injection (A2 Instagram xabari, A3/A4 chat) | AI chat: kalit-so'z filtri, faqat `user/assistant` tarix, vositalar ruxsat + egalik bilan (`src/routes/ai.js`); Instagram auto-javobda vosita yo'q | R-06 |
| I | Push payload | Web Push shifrlangan (VAPID, `web-push`); endpoint allow-list (`src/routes/push.js`) | Qulflangan ekranda mijoz ismi/telefoni ko'rinadi |
| S | Provayder o'rniga soxta server (MITM) | TLS; `ALLOW_INSECURE_TLS` production'da e'tiborsiz | DB TLS `rejectUnauthorized` faqat `DATABASE_SSL_STRICT=true` da |
| I | Wazzup'ga ortiqcha ma'lumot | — | R-17 |

### TB4 / TB7 — Hosting, baza, konsol

| STRIDE | Tahdid | Nazorat | Qoldiq |
|---|---|---|---|
| I | DB dump / Volume o'g'irlanishi (A7) | Zaxiralar AES-256-GCM; parollar bcrypt | R-04 (sirlar ochiq), sessiya jadvalida bcrypt hash nusxasi |
| T | Zaxirani o'zgartirib tiklash | GCM teg tekshiruvi; `ALLOW_RESTORE=true` + `--yes`; qisman zaxirani rad etish (`scripts/restore_database.js`) | — |
| T | Tasodifiy/yovuz ma'lumot o'chirish skriptlari | `_guard.js` (production emas + `ALLOW_DEMO_SEED` + `--yes`); HTTP favqulodda endpoint'lar olib tashlangan | R-13 |
| D | Sxema o'zgarishida ma'lumot yo'qolishi | — | R-13 |
| S | Zaif sirlar bilan ishga tushish | Production'da `SESSION_SECRET`/`JWT_SECRET` < 32 → exit; MemoryStore → exit | — |

### TB5 / E13 — WebSocket

| STRIDE | Tahdid | Nazorat (`src/server.js`) | Qoldiq |
|---|---|---|---|
| S | Cross-Site WebSocket Hijacking | `Origin` majburiy va tekshiriladi | R-16 |
| S | Soxta cookie | `cookie-signature.unsign` + store'da sessiya | — |
| I | Boshqa tenant / begona sdelka hodisalari | `tenantId`'siz hodisa yuborilmaydi; tenant mosligi; `deal` obyekti bo'lsa `canAccessDeal` | R-07 |
| D | Katta xabar | `maxPayload` 64 KiB; mijoz xabarlari qayta ishlanmaydi | — |

### E14 — `/uploads`

| STRIDE | Tahdid | Nazorat | Qoldiq |
|---|---|---|---|
| I | Fayllarni sanab topish | UUID nomlar; vazifa ilovalari sessiya + tenant | R-07b |
| T/E | HTML/SVG yuklab o'z domenimizda XSS | Kengaytma allowlist + magic bytes (`src/utils/fileSniff.js`), nosniff, `sandbox` CSP, majburiy yuklab olish | — |

## 4. Qoldiq risklar (Residual risks)

Har bir band kodda tekshirildi. "Holat" ustuni `FINDINGS.md` dagi ID bilan bog'langan bo'lsa ko'rsatilgan.

| ID | Risk | Kod dalili | Kompensatsiya | Daraja (ichki baho) | Tavsiya |
|---|---|---|---|---|---|
| R-01 | **CSP inline skript va handler'larga ruxsat beradi** (`script-src 'unsafe-inline'`, `script-src-attr 'unsafe-inline'`). Escape'dan o'tib ketgan har qanday sink to'liq XSS bo'ladi | `src/server.js` helmet `contentSecurityPolicy` | Hamma joyda kontekstga mos escape; `connect-src 'self'` + o'z `ws/wss` host; `object-src 'none'`; `frame-ancestors 'none'`; tashqi skript faqat 2 CDN. `img-src https:` orqali GET-eksfiltratsiya kanali qoladi | O'rta (`CSP-01`) | Inline handler'larni `addEventListener` ga ko'chirish, nonce + `strict-dynamic`, avval Report-Only |
| R-02 | **Webhook token — bitta per-tenant sir, URL ichida**; barcha integratsiyalar (lead, Meta, Wazzup, Umnico, ATS, 1C, Telegram) bir xil tokenni ishlatadi. Rotatsiya mumkin (admin tugmasi, audit), lekin hammasi birga almashadi. **`?token=` query'da ham qabul qilinadi**: `verifyMakeToken`, `verifyYuboramanToken`, `verifyTelegramSecret`. Legacy env tokenlar (`WEBHOOK_SECRET_TOKEN`, `YUBORAMAN_SECRET_TOKEN`) oddiy `===` bilan solishtiriladi | `src/routes/webhook.js`; `src/routes/settings.js` `/webhook-token/rotate`; `1C checkauth` javobida token qaytariladi (`src/routes/oneC.js`) | 24 bayt tasodifiy (yangi tenantlar), log redaksiyasi, rotatsiya | O'rta (`L-15`, `INT-06`) | Integratsiya bo'yicha alohida tokenlar; faqat sarlavha/path; legacy env'larni o'chirish; `timingSafeEqual` |
| R-03 | **Telegram bot webhook `X-Telegram-Bot-Api-Secret-Token` ni talab qilmaydi**, agar URL'da tenant token bo'lsa (mavjud mijozlarning `setWebhook` sozlamasi buzilmasligi uchun). Sarlavha faqat legacy (`TELEGRAM_WEBHOOK_SECRET`) yo'lda tekshiriladi | `src/routes/webhook.js` `verifyTelegramSecret` | Token tasodifiy va rotatsiya qilinadi | Past (`L-14`) | `setWebhook(secret_token)` va sarlavhani majburiy qilish |
| R-04 | **Integratsiya sirlari bazada ochiq matnda** (`CompanySettings`: Telegram sessiya satri, Meta/Wazzup/Umnico tokenlari, ATS va AI kalitlari; `InstagramAccount.accessToken`). Shuningdek `session.sess` JSON'ida foydalanuvchining bcrypt hash nusxasi (`passwordHash`) saqlanadi | `prisma/schema.prisma`; `src/routes/auth.js` (`req.session.passwordHash`) | API/HTML'da qaytarilmaydi, faqat admin yozadi, zaxiralar shifrlangan, loglarga tushmaydi | O'rta (`INT-09`) | Maydon darajasida AES-GCM (`CONFIG_ENCRYPTION_KEY`); sessiyada hash o'rniga `pv` |
| R-05 | **Matematik captcha** (bir xonali sonlar yig'indisi/ayirmasi) maqsadli botga qarshi kuchsiz | `src/routes/auth.js` `generateCaptcha`, `src/server.js` `/login` | Login 20/daq, email+IP va per-account lockout, bcrypt | Past (`L-13`) | Kuchliroq challenge yoki IP-reputatsiya; MFA adminlar uchun |
| R-06 | **AI provayderlar mijoz PII'sini oladi**: AI chat — sdelka konteksti (mijoz ismi, telefoni, shahri, izoh), vosita natijalari; Instagram auto-javob — mijoz bilan suhbat tarixi; qo'ng'iroq tahlili — audio yozuv (Gemini). **Prompt injection** cheklangan, lekin bartaraf etilmagan: kalit-so'z filtri faqat oxirgi foydalanuvchi xabarida; Instagram auto-javob mijoz matnini to'g'ridan-to'g'ri promptga qo'yadi va javobni mijozga avtomatik yuboradi. Vositalar (`search_crm_universal`, `assign_delivery_driver`, `create_task`) endi ruxsat va egalik bilan tekshiriladi | `src/routes/ai.js`, `src/services/instagramAiAssistant.js`, `src/services/aiCallAnalysis.js` | Mijoz tarixidan `tool/system` rollari olib tashlanadi (40 xabar, 8000 belgi); AI chat 40/daq; auto-javob faqat Premium va admin yoqqanda | O'rta | Provayder DPA'lari; PII minimizatsiya; auto-javobga kontent filtri |
| R-07 | **WebSocket**: `telegram_message`, `instagram_message`, `incoming_call`/`call_updated` hodisalari tenantdagi **barcha** autentifikatsiyalangan socketlarga yuboriladi (bo'lim ruxsati tekshirilmaydi; egalik filtri faqat `deal` maydoni bo'lsa). Socket faqat ulanishda tekshiriladi — logout, bloklash, mutlaq muddat tugashi ochiq socketni uzmaydi | `src/server.js` `broadcast`, `wss.on('connection')` | Tenant filtri; sdelka hodisalarida egalik | O'rta | Hodisa turiga qarab bo'lim filtri; davriy sessiya qayta tekshiruvi |
| R-07b | **Chat media — ommaviy capability URL** (`/uploads/inst_<uuid>`, `/uploads/tg_<uuid>`), autentifikatsiyasiz: Wazzup/Meta ularni mijozga yetkazish uchun yuklab olishi shart. URL sizsa (forward, log) fayl ochiq. 15 kundan keyin diskdan o'chiriladi | `src/server.js` `/uploads`; `src/startup/backgroundJobs.js` | UUID (122 bit), nosniff, sandbox, media bo'lmaganini majburiy yuklab olish | Past | Imzolangan, muddatli URL'lar |
| R-08 | **Eski (massiv) ruxsat formati bo'limlarni amallarsiz beradi**: `allowedSections = ["warehouse",...]` — `sections` beriladi, `actions = []`. Bunday operator bo'limni ko'radi, lekin amallarni (shu jumladan yadro `deals.create`) bajara olmaydi; bunday manager endi cheklangan hisoblanadi. Kutilmagan xatti-harakat — xavfsizlik tomoniga | `src/middleware/auth.js` `parseAccess` | Admin ruxsatlarni yangi formatda qayta saqlaganda tuzaladi | Past (`L-16`) | Bir martalik migratsiya |
| R-09 | **Ba'zi loglarda redaksiya yo'q**: Meta webhook `"[Signature Check] ... URL: ${req.originalUrl}"` — tenant tokeni ochiq yoziladi; `error_logs.path` = `req.originalUrl` (yo'l va query'dagi token); spam deb rad etilgan lead'ning xom tanasi `JSON.stringify(rawData)` bilan shartsiz loglanadi | `src/routes/webhook.js` (verifyWebhookToken), `src/server.js` (xato handler → `xatoniYoz`), `src/services/leadService.js` (`Universal Lead Blocked`) | Asosiy so'rov logi va boshqa webhook loglari niqoblangan | Past–O'rta | Shu uch joyda `redactPath`/`rawPayload` |
| R-10 | **Telefoniya webhook imzosi ixtiyoriy va zaif**: faqat `TELEPHONY_VERIFY_SIGNATURE=true` va global `TELEPHONY_WEBHOOK_SECRET` bo'lsa; HMAC emas — sirning o'zi `X-Telephony-Signature`/`X-Signature` sarlavhasida yoki **`?signature=` query'da**, `===` bilan solishtiriladi | `src/services/telephony/baseAdapter.js`, `telephonyService.js`, `config.js` | Tenant token majburiy | Past–O'rta | Provayder bo'yicha HMAC, `timingSafeEqual` |
| R-11 | **Admin sozlamasi orqali ko'r SSRF**: Asterisk/FreePBX adapteri admin kiritgan `telephonyDomain` bazaviy URL'iga oddiy `fetch` bilan murojaat qiladi (`safeFetch` emas); javob tanasi qaytarilmaydi. (OnlinePBX, Sipuni, Zadarma, Mango — qat'iy provayder hostlari) | `src/services/telephony/adapters/sipAdapters.js` (`AsteriskAdapter`) | Faqat admin (A5) yoza oladi; javob echo qilinmaydi (`INT-04`) | Past | `safeFetch` yoki host allow-list |
| R-12 | **Rate limit va lockout jarayon xotirasida**: restart'da nolga tushadi, bir nechta replikada bo'linmaydi; kalit IP bo'yicha (`trust proxy 1`) | `src/middleware/security.js`, `src/routes/auth.js` | Hozir bitta replika | Past | Umumiy store (Redis/Postgres) |
| R-13 | ~~Sxema `prisma db push --accept-data-loss` bilan har ishga tushishda moslashtiriladi~~ **Tuzatildi (2026-10-21):** sxema `prisma/migrations/` + `prisma migrate deploy` (`scripts/migrate-deploy.js`) bilan boshqariladi, `db push` hech qayerda yo'q. Root'dagi `seed_ig.js` barcha Instagram xabarlarini `_guard` siz o'chiradi (konsol kirishi talab qilinadi) | `Procfile`, `scripts/prisma-generate.js`, `src/startup/initDb.js`; `seed_ig.js` | Deploy oldidan zaxira (SECURITY.md 13.7) | O'rta (yaxlitlik) | Versiyalangan `prisma migrate deploy`; skriptni guard ostiga olish |
| R-14 | **Yangi xodimning standart roli `manager`** (`role` berilmasa) — `allowedSections` yozilmagan manager barcha bo'lim va amallarga ega. `extra/tools` sahifasidagi "Rollar bo'yicha cheklovlar matritsasi" (`/api/tools/permissions`, `canDeleteDeals` va h.k.) saqlanadi, lekin **hech qayerda qo'llanmaydi** — admin uni nazorat deb o'ylashi mumkin | `src/routes/settings.js` `POST /users`; `src/routes/auth.js` `handleRegister`; `src/routes/tools.js` | Faqat admin xodim qo'shadi | O'rta (konfiguratsiya xatosi xavfi) | Standart rol `operator`; matritsani olib tashlash yoki ulash |
| R-15 | **Ikki xil parol siyosati**: `/api/auth/register` va `change-password` maxsus belgini talab qiladi, `/api/settings/users` (asosiy xodim qo'shish/tahrirlash) — yo'q; `reset-password.js` faqat ≥ 8 belgi. `reset-password.js` `mustChangePassword=true` qo'yadi, lekin bu maydon kodda **tekshirilmaydi** | `src/routes/auth.js`, `src/routes/settings.js`, `reset-password.js` | bcrypt 12, lockout | Past | Yagona `validatePassword`; `mustChangePassword` ni qo'llash |
| R-16 | **Kodga yozilgan CORS/WebSocket origin'lari**: `https://selo.uz`, `https://www.selo.uz`, `https://selo.up.railway.app` har bir mijoz o'rnatmasida credentials bilan ruxsat etilgan. Wazzup sinxronizatsiyasi `APP_URL` bo'lmasa `https://selo.up.railway.app` ni webhook manzili sifatida ro'yxatdan o'tkazadi | `src/server.js` `ALLOWED_ORIGINS`; `src/startup/backgroundJobs.js` `syncWazzupUsers` | `SameSite=Lax` saytlararo fetch/WS'da sessiya cookie'sini yubormaydi | Past–O'rta | Ro'yxatni faqat env'dan; bu domenlar egaligini tasdiqlash |
| R-17 | **Wazzup avtomatik sinxronizatsiyasi**: har 12 soatda token'siz `${APP_URL}/api/instagram/webhook` manzilini Wazzup'da qayta ro'yxatdan o'tkazadi (token'siz POST'lar 401 bilan rad etiladi, admin kiritgan tokenli URL ustidan yoziladi) va bazadagi **barcha** faol foydalanuvchilarning ID va ism/email'ini Wazzup'ga yuboradi (tenant filtrisiz, birinchi `CompanySettings` kaliti bilan). Shuningdek `/api/telegram` ga ikki router ulangan: `telegram.js` birinchi javob beradi, shuning uchun `telegramChat.js` dagi tashqi yuborish (Wazzup/Bot API) va UUID+magic-byte'li fayl yuklash **ishlamaydi** (yetib bo'lmaydigan kod); amaldagi `POST /api/telegram/upload-base64` faylni saqlamaydi, base64'ni qaytaradi | `src/startup/backgroundJobs.js`; `src/server.js` (426–427-satrlar); `src/routes/telegram.js` | Telegram `attachmentUrl` faqat `http(s)`, `/uploads/` yoki `data:image/*` qabul qiladi | O'rta (funksional + ma'lumot oqimi) | Sinxronizatsiyani tenant tokeni bilan; routerlarni birlashtirish |
| R-18 | **Audit jurnali**: `audit_logs` da `tenantId` yo'q, saqlash muddati va o'zgarmaslik kafolati yo'q (ilova DB foydalanuvchisi o'chira oladi); sdelka/mijoz/xodim o'zgarishlarining hammasi ham yozilmaydi (ActivityLog qisman qoplaydi) | `src/middleware/auditLog.js` | — | Past | Append-only jadval yoki tashqi log, tenantId |

## 5. Ataylab doiradan tashqari

- Railway platformasi, PostgreSQL provayderi va tashqi API provayderlarining o'z xavfsizligi.
- `SELO-Demo-Multitenant`, `SELO-Test-Design` nusxalari (`FINDINGS.md` — tuzatishlarni olmagan).
- Xodim qurilmalari xavfsizligi (brauzer, OS).
