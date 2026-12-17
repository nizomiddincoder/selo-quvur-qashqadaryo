# Selo CRM — Ma'lumotlar inventarizatsiyasi

Manba: `prisma/schema.prisma`, `src/routes/*`, `src/services/*`, `src/startup/backgroundJobs.js`.
Bu hujjat **texnik** inventarizatsiya; huquqiy xulosa emas. Huquqiy savollar 6-bo'limda
egasi va uning yuristlari uchun ochiq qoldirilgan.

Belgilar: **PII** — shaxsga doir ma'lumot; **S** — maxfiy/sir; **F** — moliyaviy.

## 1. Saqlanadigan ma'lumotlar (Prisma modeli bo'yicha)

### 1.1 Mijozlar va kontaktlar

| Model (jadval) | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `Client` | `name`, `phone`, `phone2`, `email`, `address`, `city`, `notes`, `company*` (nom, manzil, telefon, email, sayt) | PII | Lead webhook'lari, import (Excel), chat va qo'lda kiritish orqali |
| `Client` | `debt`, `debtDate`, `debtNotes` | PII + F | Qarzdorlik (nasiya) |
| `Client` | `instagramId`, `instagramUsername`, `telegramId`, `telegramUsername`, `umnicoLeadId`, `umnicoSourceId` | PII (identifikator) | Messenjer identifikatorlari |
| `Contact` (`contacts`) | `firstName`, `lastName`, `email`, `phone`, `phone2`, `position`, `city`, `source`, `tags`, messenjer ID'lari | PII | Meta lead'larida kontakt sifatida ham |
| `Company` (`companies`) | `name`, `industry`, `website`, `phone`, `address` | Biznes (yakka tadbirkor bo'lsa PII) | B2B mijozlar |

### 1.2 Sdelkalar, nasiya, yetkazib berish

| Model | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `Deal` | `productName`, `amount`, `paidAmount`, `costPrice`, `currency`, `status`, `notes`, `customFields` (lead formasi javoblari, JSON), `source`, `tags`, `driverPhone`, `warehouse`, `deliveryPrice` | F; `notes`/`customFields`/`driverPhone` — PII bo'lishi mumkin | `customFields`: ≤ 50 kalit, kalit ≤ 100, qiymat ≤ 500 belgi |
| `Installment` | `dueDate`, `amount`, `paid`, `month`, `notes` | F | Nasiya to'lov jadvali |
| `DeliveryLog` | `shopirName`, `destination`, `collectedAmount`, `paymentNotes`, `notes`, `updatedBy` | F + PII | |
| `DealStageHistory`, `ActivityLog`, `Activity` | Kim, qachon, nima o'zgardi; `details`/`description` erkin matn | PII bo'lishi mumkin | Tarix |
| `Task`, `TaskComment`, `TaskChecklistItem`, `TaskActivity` | `title`, `description`, `result`, `content` | PII bo'lishi mumkin | |
| `TaskAttachment` | `fileName`, `fileUrl`, `fileSize`, `fileType`, `uploadedById` + fayl `UPLOADS_DIR/tasks/` | PII bo'lishi mumkin | Fayl faqat sessiya + tenant bilan ochiladi |
| `Expense`, `MarketingLog`, `WarehouseStock`, `WarehouseLog`, `ProductCatalog`, `OneCProductMap`, `Plan` | Moliya/ombor | F | `WarehouseLog.userName` — xodim ismi |
| `Shopir`, `IshonchFilial` | `name`, `phone`, `region`, `price`, `notes` | PII (haydovchilar) | |

### 1.3 Chatlar

| Model | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `InstagramMessage` | `text`, `senderId`, `recipientId`, `timestamp`, `attachmentType`, `attachmentUrl`, `isOutgoing`, `isAiGenerated`, `isComment` | PII (kommunikatsiya mazmuni) | `attachmentUrl` — Meta CDN yoki `/uploads/inst_<uuid>` |
| `TelegramMessage` | o'sha + `attachmentUrl` (http(s), `/uploads/`, yoki `data:image/*` base64) | PII | |
| `InstagramAccount` | `accountId`, `accessToken`, `username` | S | |
| Disk: `UPLOADS_DIR/inst_*`, `UPLOADS_DIR/tg_*` | Mijozga yuborilgan rasm/hujjat/audio/video | PII | Ommaviy capability URL (UUID) |

### 1.4 Qo'ng'iroqlar

| Model | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `CallLog` (`call_logs`) | `callId`, `provider`, `type`, `fromNumber`, `toNumber`, `clientName`, `duration`, `status`, `startedAt/answeredAt/endedAt`, `sipExtension`, `notes` | PII | ATS webhook yoki Moizvonki so'rovi |
| `CallLog` | `recordingUrl` | PII (havola) | Audio **serverda saqlanmaydi** — provayder hostidagi URL. Tahlil uchun vaqtincha yuklanadi (`safeFetch`, ≤ 20 MB) va Gemini'ga yuboriladi |
| `CallLog` | `transcript`, `aiSummary`, `aiSentiment`, `aiCustomerSummary`, `aiOperatorSummary`, `aiRecommendations`, `aiScore`, `aiAnalyzedAt`, `aiReviewedAt` | PII + xodim baholash | Premium (`telephonyAi`); `aiScore` operator KPI'siga ta'sir qiladi |

### 1.5 Xodimlar

| Model | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `User` | `email`, `fullName`, `name`, `phone`, `avatar` (data URL ≤ 2 MB yoki URL), `role`, `isActive`, `allowedSections`, `moizvonkiAccount`, `sipExtension`, `isPlatformOwner`, `mustChangePassword` | PII | Email unikal; xodim email'siz qo'shilsa `xodim-…@noemail.selo.internal` yaratiladi |
| `User.password` | bcrypt (cost 12) | S | |
| `ManagerSalary`, `ManagerFine` | `baseSalary`, `advance`, `bonus`, `kpiBonus`, jarima `amount`, `reason` | PII + F | Ish haqi |
| `UserSessionLog` (`user_session_logs`) | Kun bo'yicha `firstLogin`, `lastPing`, `activeSeconds`, `idleSeconds`, `status`, `totalActions`, `device`, `ipAddress` | PII (xodim monitoringi) | `POST /api/activity/ping` (IP va User-Agent) |
| `UserActivityLog` | `date`, `sessionStart`, `lastPing`, `durationMin` | PII | |

### 1.6 Sessiya, audit, xato jurnallari

| Jadval | Maydonlar | Tur | Izoh |
|---|---|---|---|
| `session` | `sid`, `sess` (JSON: `userId`, `user` {id, email, fullName, role, tenantId, isPlatformOwner, allowedSections}, **`passwordHash`** (bcrypt nusxasi), `csrfToken`, `loginAt`, captcha), `expire` | PII + S | `connect-pg-simple` |
| `audit_logs` | `action`, `details` (masalan, login email'i, AI savolining 200 belgisi, lead `clientId/dealId`, Meta `page_id/leadgen_id`), `userId`, `userEmail`, `ipAddress`, `userAgent` | PII | `tenantId` ustuni yo'q |
| `error_logs` | `tenantId`, `userId`, `method`, `path` (to'liq `originalUrl`), `message`, `stack`, `requestId` | Texnik (PII bo'lishi mumkin) | Faqat 5xx |
| Konsol loglari (Railway) | So'rov yo'li (uzun bo'laklar niqoblangan), IP (CSRF/rate-limit/IP allow-list ogohlantirishlari), niqoblangan telefon/ism, lockout'da email | PII (cheklangan) | Uchinchi tomon (hosting) |

### 1.7 Push obunalari

| Model | Maydonlar | Tur |
|---|---|---|
| `PushSubscription` (`push_subscriptions`) | `endpoint` (brauzer push xizmati URL'i), `keys` (`p256dh`, `auth`), `userAgent`, `userId` | PII (qurilma identifikatori) |

### 1.8 Integratsiya sirlari va sozlamalar

| Model / joy | Maydonlar | Tur | Himoya |
|---|---|---|---|
| `CompanySettings` | `telegramSessionString` (to'liq Telegram akkaunt sessiyasi), `telegramApiId`, `telegramApiHash`, `telegramPhone` | S + PII | API/HTML'da qaytarilmaydi (`has_*`), **ochiq matnda** saqlanadi |
| `CompanySettings` | `instagramAccessToken`, `instagramPageId`, `instagramVerifyToken`, `wazzupApiKey`, `umnicoApiToken`, `umnicoUserId` | S | o'sha |
| `CompanySettings` | `moizvonkiSubdomain`, `moizvonkiApiKey`, `moizvonkiUserName`, `telephonyProvider`, `telephonyDomain`, `telephonyApiKey`, `telephonyApiSecret`, `telephonyExtension`, `telephonyCallUrl` | S | o'sha |
| `CompanySettings` | `aiDeepseekKey`, `aiXaiKey`, `aiGeminiKey`, `aiOpenaiKey`, `aiClaudeKey`, `aiBusinessContext`, `aiTone`, `instagramAiPrompt` | S (kalitlar) | o'sha |
| `Tenant` | `webhookToken`, `name`, `slug`, `settings` (JSON: round-robin, avto-xabarlar, ruxsatlar matritsasi) | S (token) | Token faqat adminga ko'rsatiladi |
| `Subscription`, `Invoice` | Tarif to'lovlari (sxemada bor) | F | |
| Muhit o'zgaruvchilari | `SESSION_SECRET`, `JWT_SECRET`, `APP_SECRET`, `BACKUP_ENCRYPTION_KEY`, Meta/Wazzup/Telegram/ATS/AI kalitlari, `VAPID_PRIVATE_KEY`, `DATABASE_URL` | S | Railway env |

### 1.9 Zaxiralar

| Turi | Tarkib | Joy | Shifrlash |
|---|---|---|---|
| Ilova ichidagi kunlik | `users` (id, email, fullName, role, isActive, createdAt — **parolsiz**), `clients` (barcha ustunlar), `deals`, `tasks`, `stages`, `pipelines`, `warehouseStock`, `expenses` — **barcha tenantlar** | `PERSISTENT_DATA_DIR/backups` | AES-256-GCM (production'da majburiy) |
| CLI (`npm run db:backup`) | 51 jadval (`src/config/backupTables.js` — sxemadagi hamma model, `session` dan tashqari): `user` (bcrypt hash bilan), `companySettings` (**barcha integratsiya sirlari**), chat xabarlari, qo'ng'iroqlar, push obunalari, `audit_logs`, `error_logs`, yopilgan oylar va to'lovlar | `BACKUPS_DIR` (`PERSISTENT_DATA_DIR/backups`, bo'lmasa `./backups`) | AES-256-GCM; ochiq faqat lokal `--plaintext` |
| Hosting | Railway Postgres o'z zaxiralari | Provayder | Provayder siyosati |

## 2. Saqlash muddatlari (kodda belgilangan)

| Ma'lumot | Muddat | Mexanizm | Manba |
|---|---|---|---|
| Brauzer sessiyasi | Cookie 8 soat (`SESSION_MAX_AGE_MS`); server tomonda mutlaq 12 soat (`SESSION_ABSOLUTE_HOURS`) | Muddati o'tgan `session` qatorlari `connect-pg-simple` standart pruning'i bilan o'chiriladi; mutlaq muddat keyingi so'rovda sessiyani yo'q qiladi | `src/server.js`, `src/middleware/auth.js` |
| Captcha javobi | 5–10 daqiqa, bir martalik | Sessiyada | `src/routes/auth.js` |
| Login urinishlari hisoblagichi | 15 daqiqa | Xotira | `src/routes/auth.js` |
| Telegram userbot login jarayoni | 10 daqiqa | Xotira | `src/routes/telegram.js` |
| Telefoniya idempotentlik keshi | 10 daqiqa | Xotira | `src/services/telephony/telephonyService.js` |
| `/uploads` ildizidagi fayllar (chat media) | **15 kun** (fayl `mtime` dan) | Kundalik fon vazifasi; DB'dagi `attachmentUrl` qoladi, lekin fayl ochilmaydi | `src/startup/backgroundJobs.js` |
| `/uploads/tasks/*` (vazifa ilovalari) | Cheklanmagan | Ilova o'chirilganda fayl ham o'chiriladi; **vazifa butunlay o'chirilganda fayl diskda qoladi** (`TaskAttachment` qatori cascade bilan o'chadi) | `src/routes/kanban.js` |
| Ilova ichidagi zaxiralar | Oxirgi **14** fayl | Har yangi zaxiradan keyin eskilari o'chiriladi | `src/services/backupService.js` |
| CLI zaxiralari | Cheklanmagan | Qo'lda | `scripts/backup_database.js` |
| `error_logs` | **30 kun** | Kundalik | `src/services/errorLog.js` |
| `audit_logs`, `user_session_logs`, `UserActivityLog` | Cheklanmagan | — | — |
| Mijoz, sdelka, chat, qo'ng'iroq, xodim ma'lumotlari | Cheklanmagan (qo'lda o'chirilguncha) | — | — |
| Takroriy faol vazifalar (bir sdelka + bir sarlavha) | Ishga tushishda o'chiriladi | Fon vazifasi | `src/startup/backgroundJobs.js` |

## 3. Uchinchi tomonlarga oqimlar

| Qabul qiluvchi | Qachon | Yuboriladigan ma'lumot | Kalit / autentifikatsiya | Manba |
|---|---|---|---|---|
| **Meta Graph API** (Facebook/Instagram) | Lead Ads hodisasi; Instagram native xabar; profil olish; javob yuborish | `leadgen_id` (javobda: lead formasi maydonlari); Instagram foydalanuvchi ID; chiquvchi xabar matni va media URL | Page Access Token (env yoki `CompanySettings`), URL query'da | `src/services/leadService.js`, `src/routes/instagram.js` |
| **Wazzup24** (`api.wazzup24.com`) | Kanal ro'yxati; chiquvchi Instagram/Telegram xabar; 12 soatlik sinxronizatsiya | Xabar matni, mijoz chat ID, ilova URL'i (`/uploads/...`); sinxronizatsiyada **barcha faol xodimlarning** ID va ismi/email'i; webhook URL | `Bearer` Wazzup API key | `src/routes/instagram.js`, `src/startup/backgroundJobs.js` |
| **Umnico** (`api.umnico.com`) | Chiquvchi xabar | Matn, `umnicoLeadId`, `source`, `userId` | `Bearer` token | `src/routes/umnico.js` |
| **Telegram (MTProto)** | Userbot ulash; AI vositasi `search_telegram_drivers` | Ulashda: telefon raqami, API ID/hash, tasdiq kodi. Qidiruvda: manzil/so'rov matni (Telegram global qidiruv); `t.me/s/<kanal>` ommaviy sahifalari | Sessiya satri | `src/routes/telegram.js`, `src/routes/ai.js` |
| **Telegram Bot API** | Kiruvchi bot webhook (lead) | (kiruvchi) | URL tokeni | `src/routes/webhook.js` |
| **IP-telefoniya**: OnlinePBX (`api2.onlinepbx.ru`), Sipuni (`sipuni.com`), Zadarma (`api.zadarma.com`), Mango (`app.mango-office.ru`), Asterisk/FreePBX (admin URL), Moizvonki (`<subdomen>.moizvonki.ru`) | Qo'ng'iroq qilish, holat, Moizvonki so'rovi (har daqiqa) | Mijoz telefon raqami, ichki raqam; Moizvonki'da API kalit tanada | Provayder kalitlari | `src/services/telephony/*` |
| **Qo'ng'iroq yozuvi hosti** | AI tahlil oldidan | GET so'rov (server IP) | — | `src/services/aiCallAnalysis.js` (`safeFetch`) |
| **Google Gemini** (`generativelanguage.googleapis.com`) | AI chat (zaxira), Instagram auto-javob, qo'ng'iroq tahlili | Chat: kompaniya konteksti, CRM agregatlari, so'ralgan sdelka (mijoz ismi, telefoni, shahri, izoh, qo'ng'iroq xulosalari), xodim ismi. Auto-javob: mijoz bilan suhbat tarixi. Tahlil: **audio yozuv** (base64) + kompaniya konteksti | `x-goog-api-key` | `src/routes/ai.js`, `src/services/instagramAiAssistant.js`, `src/services/aiCallAnalysis.js` |
| **DeepSeek, OpenAI, xAI (Grok), Groq** | AI chat (tool-calling) | Yuqoridagi chat konteksti + vosita natijalari (`search_crm_universal`: mijoz/sdelka ma'lumoti ruxsat doirasida; qarz faqat nasiya bo'limi bilan; tan narx faqat admin/manager) | Bearer | `src/routes/ai.js` |
| **Anthropic Claude** | AI chat (vositasiz) | Chat konteksti | `x-api-key` | `src/routes/ai.js` |
| **Web Push** (FCM, Mozilla, Apple, WNS) | Yangi lead, vazifa eslatmasi, test | Sarlavha va matn: **mijoz ismi, telefoni, mahsulot**, vazifa sarlavhasi (payload Web Push standarti bo'yicha shifrlangan) | VAPID | `src/services/pushService.js`, `src/services/leadService.js` |
| **CDN'lar** (cdn.jsdelivr.net, cdnjs.cloudflare.com, fonts.googleapis.com/gstatic.com) | Har sahifa yuklanishida (brauzerdan) | Xodim IP manzili, User-Agent, Referer (origin) | — | `views/*`, CSP |
| **Railway** (hosting, loglar), **PostgreSQL provayderi** | Doimiy | Barcha ma'lumotlar (DB, Volume, env, konsol loglari) | — | — |

Kiruvchi manbalar (ular ham ma'lumot nazoratchisi/protsessori sifatida): Yuboraman.uz, Make/Zapier,
Meta, Wazzup24, Umnico, ATS provayderlari, 1C (mahsulot/qoldiq — PII emas).

## 4. Ma'lumot sub'ekti so'rovlari — koddagi o'chirish yo'llari

| So'rov | Kod yo'li | Natija | Cheklovlar |
|---|---|---|---|
| Mijozni o'chirish | `DELETE /api/clients/:id` (`clients.delete`) | `Client` qatori o'chadi. Prisma relation sozlamasi bo'yicha: `TelegramMessage` — cascade (o'chadi); `InstagramMessage.clientId`, `CallLog.clientId`, `Task.clientId` — ixtiyoriy relation (standart `SetNull`): **xabarlar va qo'ng'iroq yozuvlari (raqamlar, transkript) qoladi**, mijozga bog'lanmagan holda | Mijozda sdelka bo'lsa 400 — avval sdelkalar o'chirilishi kerak |
| Sdelkani o'chirish | `DELETE /api/deals/:id` (`deals.delete` + egalik) | `Task`, `ActivityLog` aniq o'chiriladi; `Installment`, `DeliveryLog`, `DealStageHistory` — cascade; `CallLog.dealId` → null | Ombor qoldig'i qaytariladi |
| Ommaviy tozalash | `POST /api/tools/cleanup` (admin, Premium `extras`) | Sanadan oldingi yopilgan sdelkalar va qarzsiz, faol sdelkasiz mijozlar; ularning vazifalari va Instagram xabarlari o'chadi; `CallLog` havolalari null | `audit_logs` `DATABASE_CLEANUP` |
| Qo'ng'iroq yozuvini o'chirish | `DELETE /api/telephony/calls/:id` (`telephony.delete`) | `CallLog` qatori | Provayderdagi audio yozuv o'chmaydi |
| Vazifa ilovasini o'chirish | `DELETE /api/kanban/tasks/:id/attachments/:attId` | Qator + diskdagi fayl | |
| Chat media fayli | Alohida yo'l yo'q | 15 kundan keyin avtomatik | |
| Xodimni o'chirish | `DELETE /api/settings/users/:id` (admin) | `ManagerSalary`, `ManagerFine` o'chadi; sdelka/vazifa biriktiruvi null; `UserSessionLog`, `UserActivityLog`, `PushSubscription` — cascade | Majburiy relation'lar (masalan, `TaskComment.userId`, `Plan.creatorId`) sababli FK xatosi berishi mumkin; amaliy muqobil — nofaol qilish (`isActive=false`), bunda ma'lumot saqlanadi. `audit_logs` dagi email/IP qoladi |
| O'z profilini o'zgartirish | `PATCH /api/auth/profile`, `/api/settings/profile` | Ism, avatar; email — joriy parol bilan | |
| Zaxiralardagi nusxalar | — | Ilova zaxiralari 14 aylanishdan keyin yo'qoladi; CLI va hosting zaxiralari — qo'lda | |
| Meta "Data Deletion Callback" | **Kodda yo'q** | `/data-deletion` ommaviy sahifasi bunday callback qo'llab-quvvatlanishini va email orqali so'rov qabul qilinishini bayon qiladi; sahifalarda shaxsiy gmail manzili kodga yozilgan (`views/legal/*.ejs`) | Sahifa matni va kontakt egasi tomonidan tekshirilishi kerak |
| Ma'lumotni eksport qilish (kirish huquqi) | `GET /api/export/excel`, sdelka/dashboard eksportlari (`deals.export`) | Ruxsat va egalik doirasida | Bitta sub'ekt bo'yicha maxsus eksport yo'q |

Ma'lumotni to'liq o'chirish uchun hozircha qo'lda ishlar ketma-ketligi kerak: sdelkalar → mijoz →
yetim Instagram xabarlari va qo'ng'iroq yozuvlari (DB orqali) → `audit_logs`/loglardagi eslatmalar →
zaxiralar aylanishi → uchinchi tomonlardagi nusxalar (Wazzup, Meta, Umnico, ATS, AI provayderlar).

## 5. Ma'lumot joylashuvi

| Joy | Nima | Geografiya |
|---|---|---|
| Railway xizmati va Volume | Ilova, `/data/uploads`, `/data/backups` | Railway loyihasida tanlangan region (kodda belgilanmagan) |
| PostgreSQL | Barcha jadvallar | Provayder/region o'rnatmaga bog'liq (Railway yoki Supabase; `DATABASE_URL`) |
| Uchinchi tomon API'lari | 3-bo'lim | Provayderlarning serverlari (asosan O'zbekistondan tashqarida) |
| Xodim brauzeri | Sessiya cookie, `XSRF-TOKEN`, Service Worker keshi, push obunasi | Qurilma |

## 6. Egasi va yuristlar uchun ochiq savollar

1. **Lokalizatsiya.** O'zbekiston Respublikasining "Shaxsga doir ma'lumotlar to'g'risida"gi
   Qonuni (2019-yil 2-iyul, O'RQ-547) va unga keyingi o'zgartishlar O'zbekiston fuqarolarining
   shaxsga doir ma'lumotlarini yig'ish, tizimlashtirish va saqlashda texnik vositalarning
   joylashuviga talab qo'yadi. Joriy topologiyada DB, Volume va zaxiralar Railway regionida,
   AI va messenjer provayderlari xorijda. Bu talab qaysi ma'lumot toifalariga va qaysi
   o'rnatmalarga tatbiq etilishi, shuningdek ro'yxatdan o'tish/xabardor qilish majburiyatlari
   **yuristlar bilan tasdiqlanishi kerak**. Hujjat bu borada xulosa bermaydi.
2. Mijozlar (lead formalari, Instagram/Telegram yozishmalari, qo'ng'iroq yozuvlari) va xodimlar
   (faollik monitoringi, IP, AI ball) ma'lumotlarini qayta ishlash uchun huquqiy asos va
   rozilik matnlari.
3. Uchinchi tomon protsessorlari (Railway, Postgres provayderi, Meta, Wazzup24, Umnico,
   Telegram, ATS provayderlari, Google, DeepSeek, OpenAI, xAI, Groq, Anthropic, push xizmatlari)
   bilan shartnomalar va transchegaraviy uzatish.
4. Saqlash muddatlari siyosati: `audit_logs`, `user_session_logs`, chat va qo'ng'iroq yozuvlari,
   CLI zaxiralari uchun kodda muddat yo'q.
5. Sub'ekt so'rovlarini bajarish tartibi (4-bo'lim) va `/data-deletion`, `/privacy` sahifalaridagi
   va'dalarning kodga mosligi (Meta callback yo'q; kontakt manzili).
6. Qo'ng'iroqlarni yozib olish va AI tahlili haqida mijoz hamda xodimlarni xabardor qilish.
