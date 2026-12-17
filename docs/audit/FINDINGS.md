# Selo CRM — ichki xavfsizlik auditi: topilmalar reestri

| | |
|---|---|
| Audit davri | 2026-10-05 — 2026-10-06 |
| Asos | OWASP ASVS 4.0.3 Level 2, OWASP Top 10 (2021) |
| Doira | Selo CRM, uchala tarif (Boshlang'ich / Standart / Premium) — yagona kod bazasi, tarif `src/config/edition.js` orqali |
| Boshlang'ich holat | git tegi `pre-audit-2026-10-05` |
| Usullar | Qo'lda kod tahlili (autentifikatsiya, kirish nazorati, injection, integratsiyalar — 4 yo'nalish, 287 API marshrut), Semgrep, gitleaks, npm audit, lokal hujum sinovlari (curl / ws / maxsus testlar) |
| Dalillar | `docs/audit/evidence/`, `docs/audit/RBAC-MATRIX.md`, `docs/audit/SBOM.cyclonedx.json` |

Bu — tashqi auditdan **oldingi** ichki tekshiruv. Tashqi auditor uchun maqsad:
nima topilgani, qanday tuzatilgani va nima ataylab qoldirilgani shaffof bo'lsin.

**Holat belgilari:** ✅ tuzatildi va test bilan tasdiqlandi · ✔ tuzatildi (qo'lda tekshirildi) · 📝 qabul qilingan qoldiq risk

## Xulosa

| Daraja | Topildi | Tuzatildi | Qoldiq |
|---|---|---|---|
| Critical | 2 | 2 | 0 |
| High | 21 | 21 | 0 |
| Medium | 26 | 24 | 2 |
| Low / Info | 16 | 11 | 5 |
| **Jami** | **65** | **58** | **7** |

Regressiya: `npm test` — 9 to'plam, xavfsizlik bo'yicha 37 ta HTTP darajasidagi tekshiruv.
Xuddi shu testlar audit oldidagi kodda **13/14 yiqiladi**, hozir uchala tarifda ham to'liq o'tadi
(`evidence/accessControl-pre-audit.md`, `evidence/accessControl-post-fix.md`).

## Critical

| ID | Topilma | Ta'sir | Holat | Commit |
|---|---|---|---|---|
| SEC-01 | `GET /api/settings/company` har qanday login qilgan foydalanuvchiga butun `CompanySettings` qatorini qaytarardi: Telegram sessiya satri, Meta/Wazzup/Umnico tokenlari, ATS va 5 ta AI kaliti | Operator kompaniya Telegram akkauntini to'liq egallaydi, pullik API kalitlarini o'g'irlaydi | ✅ | 84fc822 |
| DEP-01 | `proxy-addr` (IP spoofing, critical), `compression` (DoS), `xlsx` (prototype pollution + ReDoS, npm'da tuzatma yo'q), `multer` 1.x | Ma'lum CVE'lar | ✅ | 24a1d49 |

## High

| ID | Topilma | Holat | Commit |
|---|---|---|---|
| WS-01 | WebSocket: imzosi noto'g'ri cookie `unsign()===false` bo'lib "store yo'q" tarmog'iga tushar va autentifikatsiyadan o'tardi; tenantId'siz hodisalar hammaga ketardi | ✅ | 84fc822 |
| AUTH-01 | `/api/auth/register` baza bo'sh paytda autentifikatsiyasiz — birinchi so'rov yuborgan platforma egasi-admin bo'lardi | ✅ | b94dffd |
| AUTH-02 | `POST /api/auth/emergency-wipe`: bitta so'rov (keshdagi sessiya roli yoki query'dagi token) bilan barcha tenantlar ma'lumoti, audit jurnali va sessiyalari o'chirilardi | ✅ olib tashlandi | b94dffd |
| AC-01 | Vazifa (task) yaratib begona sdelkani "egallash"; vazifadagi `stageId` ruxsatsiz bosqich o'zgartirardi | ✅ | 97ab4ff |
| AC-02 | Sdelka ichki resurslarida IDOR: activity (o'chirish ham), installments (to'lov jadvalini almashtirish), expenses, ai-insights (+ boshqa mijoz qo'ng'irog'ini ko'rsatuvchi "fallback") | ✅ | 97ab4ff |
| AC-03 | Sdelkalar ro'yxati xatoda egalik filtrisiz qayta so'ralardi (`?page=0.5`) | ✅ | 97ab4ff |
| AC-04 | Kanban `?search=` egalik shartini (`where.OR`) ustidan yozardi | ✅ | 97ab4ff |
| AC-05 | Vazifalar GET/PATCH/complete/DELETE `/:id` — egalik tekshiruvi yo'q | ✅ | 97ab4ff |
| AC-06 | Noma'lum rol satri (`role !== 'operator'` sharti) barcha bo'lim/ruxsat tekshiruvlarini chetlab o'tardi | ✅ | 97ab4ff |
| XSS-01 | Instagram/Telegram mijoz paneli: profil nomi orqali autentifikatsiyasiz stored XSS (`escapeQuotes` atributdan chiqishga yo'l qo'yardi) | ✅ | 08e3042 |
| XSS-02 | Bildirishnomalar (har sahifada, admin uchun zero-click): vazifa sarlavhasi/vaqti | ✅ | bbab530 |
| XSS-03 | Sdelka izohlari vaqt prefiksi (drawer, zero-click), dashboard avatar/ism, telefoniya raqamlari va yozuv URL'lari, ombor tarixi, admin audit jurnali, kanban rang/ikonka/muhimlik, bosqich rangi va b. — jami ~45 joy, 33 fayl | ✅ | bbab530 |
| XSS-04 | Inline `onclick="fn('${escHtml(x)}')"` — brauzer `&#39;` ni qayta `'` ga aylantiradi; `.replace(/'/g,"\\'")` ham `\'` bilan chetlab o'tiladi | ✅ yagona `jsArg` | bbab530 |
| UPL-01 | Vazifa ilovalari ixtiyoriy kengaytma bilan (.html/.svg) — o'z domenimizda stored XSS | ✅ | 08e3042, df77d94 |
| INT-01 | `CallLog.callId` global unique, upsert faqat callId bo'yicha — bir tenant boshqasining qo'ng'iroq yozuvini o'qir (webhook javobida) va o'zgartirardi | ✅ | bc98491 |
| INT-02 | SSRF: webhook'dan kelgan `recordingUrl` server tomonidan yuklanardi (metadata 169.254.169.254, localhost, ichki tarmoq) | ✅ `safeFetch` | bc98491 |
| INT-03 | Ishlab turgan tizimda soxta ma'lumot: har bir haqiqiy chat xabaridan keyin bazaga soxta "mijoz javobi"; AI ishlamasa o'ylab topilgan transkript va ball (operator KPI/oyligiga ta'sir) | ✅ faqat `DEMO_SIMULATION` | bc98491 |
| AUTH-08 | Login'da captcha sessiyada javob bo'lmasa o'tkazib yuborilardi (bot to'g'ridan-to'g'ri POST); lockout faqat email bo'yicha — istalgan adminni doimiy bloklash | ✅ | 7a9a1ef |
| SEC-02 | Integratsiyalar sahifasi sirlarni HTML `value`/`<textarea>` ichiga yozardi | ✔ | 0618928 |
| AC-07 | AI chat: sdelka qidiruvi va vositalar (tools) egalik/ruxsatni chetlab o'tardi; mijoz `tool`/`system` xabarlarini yuborishi mumkin edi | ✅ | b94c2bc |
| AC-08 | Telegram userbot login jarayonlari faqat telefon bo'yicha — boshqa tenant admini A kompaniyaning Telegram akkauntini o'ziga ulab olishi mumkin edi | ✔ | b94c2bc |

## Medium

| ID | Topilma | Holat | Commit |
|---|---|---|---|
| CORS-01 | `origin.startsWith()` — `https://selo.uz.evil.com` credentials bilan o'tardi | ✅ | 84fc822 |
| CSRF-01 | `Authorization: Bearer x` + cookie bilan CSRF chetlab o'tilardi; istisnolar prefiks bo'yicha (register/logout/push/umnico send) | ✅ | b94dffd |
| AUTH-03 | `GET /api/auth/emergency-reset`: token query'da, kodga yozilgan zaxira parol, platforma egasi yaratardi | ✅ olib tashlandi | b94dffd |
| AUTH-04 | Login: user enumeration (matn va vaqt), turdagi xato 500 | ✅ | 7a9a1ef |
| AUTH-05 | Har login'da ishlatilmaydigan 24 soatlik JWT; API tokeni ichida butun bcrypt hash; tokenni bekor qilib bo'lmasdi | ✅ `pv` versiya | 7a9a1ef |
| AUTH-06 | Oxirgi admin o'zini pasaytira/o'chira olardi; istalgan admin platforma egasi akkauntini o'zgartirardi | ✅ | 97ab4ff |
| AUTH-07 | Profil saqlanganda sessiya `tenantId`'siz qayta yozilardi (keyingi sahifalar 1-tenant sozlamalari); email joriy parolsiz o'zgarardi; ism/avatar tekshirilmasdi | ✔ | 97ab4ff |
| AUTH-09 | Production `SESSION_SECRET`/`JWT_SECRET`siz tasodifiy kalit bilan ishga tushardi; MemoryStore'ga jim o'tardi. Endi sir yo'q bo'lsa ishga tushmaydi, qisqa bo'lsa har startda ogohlantiradi (mavjud deploylar sinmasligi uchun) | ✔ | 7a9a1ef, 844f39e |
| AUTH-10 | `requireAuth` baza xatosida eski sessiya bilan o'tkazardi (fail-open); sessiyaning mutlaq muddati yo'q edi | ✔ | c102e72 |
| AC-09 | Sdelka PATCH: `status=won` (KPI/oylik), `managerId`, `createdAt`, `clientId` ruxsatsiz o'zgarardi | ✅ | 440c7da |
| AC-10 | Global qidiruv, mijoz kartasi/ro'yxati, nasiya ro'yxatlari va eksport, CSV eksport egalikni hisobga olmasdi | ✅ | b94c2bc |
| AC-11 | `operator-leads/:userId` IDOR; chat orqali mijozni `clients.edit`'siz tahrirlash; Umnico/Telegram yuborish ruxsatsiz | ✅ | b94c2bc |
| AC-12 | Operatorlar onlayn holati barcha tenantlar bo'yicha qaytarilardi | ✅ | b94c2bc |
| AC-13 | WebSocket: har bir sdelka o'zgarishi (summa, mijoz telefoni) kompaniyadagi barcha operatorlarga | ✔ | 3e6c39a |
| AC-14 | Tarifni chetlab o'tish: Basic/Pro mijoz Premium modul sozlamalarini API orqali yozardi | ✅ | c6ee12e |
| UPL-02 | `/uploads` fayl nomlari taxmin qilinadigan (vaqt + 0..9999); vazifa ilovalari autentifikatsiyasiz; mazmun tekshirilmasdi; o'chirilgan fayl production'da qolardi | ✔ | df77d94 |
| INT-04 | Admin sozlamasi orqali SSRF: Moizvonki subdomeni hostni almashtirardi; Asterisk test javobi qaytarilardi | ✔ | bc98491 |
| INT-05 | Push obunasi ixtiyoriy endpoint (server unga POST qiladi — SSRF) | ✔ | bc98491 |
| INT-06 | Webhook tokeni `cuid` (kriptografik emas), loglarga yozilardi, almashtirib bo'lmasdi | ✔ almashtirish tugmasi | 4431014 |
| INT-07 | Loglarda shaxsiy ma'lumot: lead to'liq tanasi, telefonlar, Umnico xom tanasi, rad etilgan token | ✔ | 4431014 |
| INT-08 | Meta webhook `hub.challenge` text/html sifatida qaytarilardi (reflected XSS); kodga yozilgan verify token | ✔ | 0618928 |
| BAK-01 | Zaxiralar shifrlanmagan (barcha tenantlar mijozlari; CLI zaxirasida hash va kalitlar); restore qisman zaxiradan hamma narsani o'chirardi | ✅ round-trip | 589d39f |
| INJ-CSV | CSV eksportlarda formula injection (dashboard, KPI, AI) | ✔ | bbab530, b94c2bc |
| DOS-01 | Barcha marshrutlarda (login ham) 5 MB body; CORS rad etilganda 500 + `error_logs` yozuvi | ✔ | c102e72, 84fc822 |
| CSP-01 | CSP `script-src 'unsafe-inline'` va `script-src-attr 'unsafe-inline'` | 📝 qisman (connect-src toraytirildi) | df77d94 |
| INT-09 | Integratsiya sirlari bazada shifrlanmagan holda | 📝 | — |

## Low / Info

| ID | Topilma | Holat |
|---|---|---|
| L-01 | `/ready` DB xato matni, Node versiyasi, PID ochiq | ✔ c102e72 |
| L-02 | `X-Request-Id` tekshirilmay loglarga yozilardi | ✔ c102e72 |
| L-03 | `hpp` body parser'lardan oldin edi | ✔ c102e72 |
| L-04 | `GET /api/auth/logout` — logout CSRF | ✔ 41089e1 |
| L-05 | 1C: ichki xato matni qaytarilardi, rate limit yo'q, text/html | ✔ 41089e1, 560d199 |
| L-06 | Meta IP allow-list barcha IPv6 manzillarni o'tkazardi | ✔ 41089e1 |
| L-07 | Diagnostika ichki so'rovi `Host` sarlavhasiga admin cookie'si bilan; eksportda AI kalitlari niqoblanmasdi | ✔ 3e6c39a |
| L-08 | Rang/ikonka/nom serverda tekshirilmasdi; manager bosqichni o'chira olardi | ✔ 3e6c39a |
| L-09 | Gemini kaliti URL query'da (proksi/log) | ✔ bc98491 |
| L-10 | Telefoniya idempotency kesh tenant'siz va muddatsiz | ✔ bc98491 |
| L-11 | Zaxira yuklab olish audit jurnaliga yozilmasdi | ✔ 589d39f |
| L-12 | Port band bo'lsa server exit code 0 bilan chiqadi | 📝 operatsion |
| L-13 | Matematik captcha maqsadli botga qarshi kuchsiz | 📝 rate limit + lockout bilan kompensatsiya |
| L-14 | Telegram bot webhook `X-Telegram-Bot-Api-Secret-Token`'ni talab qilmaydi (mijozlarning mavjud `setWebhook` sozlamalari) | 📝 |
| L-15 | Ba'zi webhook marshrutlari tokenni `?token=` query'da ham qabul qiladi (orqaga moslik) | 📝 |
| L-16 | Eski (massiv) ruxsat formati bo'limlarni amallarsiz beradi | 📝 hujjatlashtirildi |

## Qabul qilingan qoldiq risklar va asoslari

| ID | Nega hozir qoldirildi | Kompensatsiya | Tavsiya etilgan keyingi qadam |
|---|---|---|---|
| CSP-01 | Ko'rinishlarda yuzlab inline `onclick` va `<script>` bloklari bor — ularni olib tashlash katta frontend refaktori | Barcha ma'lum sink'lar context-ga mos escape qilingan; `connect-src` faqat o'z host (XSS bo'lsa ham ma'lumotni tashqariga yuborib bo'lmaydi); `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'` | Inline handler'larni `addEventListener`'ga ko'chirish, nonce + `strict-dynamic`, avval `Report-Only` |
| INT-09 | Kalitlar ilova ichida ishlatilishi uchun ochiq holda kerak; shifrlash kalitni boshqarish infratuzilmasini talab qiladi | Hech bir API/HTML'da qaytarilmaydi, faqat admin yozadi, zaxiralar shifrlanadi, loglarga tushmaydi | `CONFIG_ENCRYPTION_KEY` bilan maydon darajasida AES-GCM |
| L-14, L-15 | Mijozlarning mavjud integratsiyalari sinmasligi uchun | Token kriptografik tasodifiy, admin bir bosishda almashtiradi, loglarda niqoblanadi | Keyingi versiyada `secret_token` va faqat path-token |

## Funktsional xatolar (audit davomida topilgan, tuzatilgan)

| ID | Xato | Holat | Commit |
|---|---|---|---|
| FN-01 | Telegram chat: bir xil yo'llarda ikki router — demo nusxa javob berardi; xabarlar mijozga **yuborilmasdi**, fayl biriktirish ishlamasdi | ✔ | cbcb71e |
| FN-02 | Wazzup fon sinxronlashi har 12 soatda webhook'ni tokensiz manzilga qayta yozib, ishlab turgan Instagram integratsiyasini buzardi; boshqa domenni standart qilardi; barcha tenant xodimlarini bitta akkauntga yuborardi | ✔ | cbcb71e |
| FN-03 | Profil saqlanganda sessiya tenantId'ni yo'qotardi | ✔ | 97ab4ff |
| FN-04 | Vazifalar sahifasi sarlavhasi va haqiqiy filtr mos emas edi (ertangi vazifalar "yo'qolgan"dek) | ✔ | 08e3042 |
| FN-05 | Instagram Direct'da faqat Page ID'ni saqlash tokenni o'chirardi | ✔ | 0618928 |
| FN-06 | `mustChangePassword` o'rnatilardi, lekin hech qayerda talab qilinmasdi; uch xil parol siyosati | ✔ | cbcb71e |
| FN-07 | Vazifa ilovasi production'da (PERSISTENT_DATA_DIR) o'chirilmasdi; vazifa o'chirilsa fayllar qolardi | ✔ | df77d94, cbcb71e |
| FN-08 | Data-deletion sahifasi mavjud bo'lmagan Meta callback'ni va'da qilardi; aloqa emaili kodga yozilgan | ✔ | cbcb71e |
| FN-09 | `npm run admin:create` / `db:clear` mavjud bo'lmagan fayllarga ishora qilardi | ✔ | cbcb71e |
| FN-10 | Logout/bloklashdan keyin WebSocket ochiq qolib, real vaqt ma'lumotini olishda davom etardi | ✔ | cbcb71e |

## Ijobiy jihatlar (auditor uchun)

- SQL injection topilmadi: barcha raw SQL statik yoki parametrlangan; jadval nomlari whitelist yoki katalogdan.
- Mass-assignment yo'q: yozish marshrutlari maydonlarni aniq tanlaydi.
- bcrypt cost 12; login'da sessiya va CSRF tokeni yangilanadi; parol o'zgarsa sessiyalar va API tokenlar bekor bo'ladi.
- `protect` har so'rovda foydalanuvchini bazadan qayta o'qiydi (rol, faollik, tenant holati).
- Xato javoblarida stack trace yo'q (so'rov ID bilan umumiy xabar).
- Meta webhook HMAC `timingSafeEqual` bilan, production'da majburiy.
- Git tarixida sir topilmadi (gitleaks).

## Audit doirasidan tashqari (qisqa ko'rik)

`SELO-Demo-Multitenant` va `SELO-Test-Design` nusxalari bu tuzatishlarni **olmagan**
(qisqa ko'rik natijasi: SEC-01, WS-01, AUTH-01/02/03, CSRF-01, CORS-01, INT-02, AC-02/03/04,
DEP-01, INT-03 ularda mavjud). Ular tashqi auditga berilmasligi yoki avval shu kod bazasidan
qayta qurilishi kerak.
