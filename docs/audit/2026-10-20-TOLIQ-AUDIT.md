# Selo CRM — To'liq texnik audit (Premium tarifi)

| | |
|---|---|
| Sana | 2026-10-20 |
| Doira | `SELO-Premium-Toza` — butun kod bazasi (323 API marshrut, 90 ming qator), `EDITION='premium'` |
| Usul | 6 yo'nalish bo'yicha parallel qo'lda kod tahlili (auth/sozlamalar, CRM yadrosi, moliya, integratsiyalar, frontend, infratuzilma), har bir Critical/High topilma asosiy auditor tomonidan manba kodda qayta tasdiqlandi; `npm test` (19 to'plam) lokal Postgres'da ishga tushirildi; `npm audit`, `prisma validate` |
| Oldingi audit | `docs/audit/FINDINGS.md` (2026-10-05, 65 xavfsizlik topilmasi, 58 tuzatilgan) — ular bu yerda QAYTA KELTIRILMAGAN; 12 tasi tasodifiy tanlab tekshirildi, hammasi haqiqatan tuzatilgan |
| Daraja belgilari | **Critical** — ma'lumot yo'qolishi/ishlab chiqarish to'xtashi · **High** — noto'g'ri pul/hisob, xavfsizlik, asosiy funksiya ishlamaydi · **Medium** — funksional xato, foydalanuvchi sezadi · **Low** — sifat, tozalik, kelajakdagi xavf |

## Umumiy xulosa

Loyiha xavfsizlik jihatidan avvalgi auditdan keyin ancha mustahkam (CSRF, sessiya, IDOR, SSRF, zaxira shifrlash — hammasi joyida). Lekin **"mukammal CRM" darajasiga yetish uchun asosiy muammo xavfsizlik emas, balki hisob-kitob to'g'riligi, ma'lumot yaxlitligi va bir xil mantiqning 5–6 joyda har xil yozilgani**. Eng jiddiy topilmalar:

1. **Ishlab chiqarish bazasi har `npm install`/`build`/`start`da `prisma db push --accept-data-loss` bilan qayta yoziladi** — migratsiya tarixi yo'q, ustun nomi o'zgarsa ma'lumot jim o'chadi (Critical).
2. **Ombor sahifasini ochish (GET) ombordagi qoldiqni o'chiradi** — `deleteMany` o'qish so'rovida (High).
3. **KPI stavkasi 120 000 so'm kodga qattiq yozilgan** — admin sozlamasi e'tiborga olinmaydi; oy yopish esa sozlamani oladi → oylik hisob ikki xil (High).
4. **Xodimlar faolligi (Davomat/KPI) soxta ko'rsatkich qaytaradi** — sessiyasi yo'q xodim "🟢 Aktiv, 7.5 soat onlayn" (High).
5. **"Shu hafta" / "O'tgan oy" filtrlarida Tahlil paneli nol ko'rsatadi** — filtr funksiyasida bu ikki holat yo'q (High).
6. **Sdelka holati (won/lost/closedAt/ombor) 5 ta turli yo'lda 5 xil hisoblanadi** — bulk, import, vazifa, PATCH, create (High).
7. **Operator Trello orqali begona sdelkaga ega chiqishi mumkin** — AC-01'ning qayta ochilishi (High).
8. **Har ishga tushishda barcha kompaniyalardagi bir xil nomli vazifalar o'chiriladi** (High).
9. **Meta/Make lead takrorlanishiga qarshi himoya o'lik kod** — provayder qayta yuborsa ikkita sdelka (High).
10. **Parolni tiklagan operator tizimga kira olmaydi** — `/settings` faqat admin/manager uchun, lekin hamma sahifa o'sha yerga yo'naltiriladi (High).

| Daraja | Soni (taxminan) |
|---|---|
| Critical | 1 |
| High | 25 |
| Medium | ~70 |
| Low / Info | ~70 |
| **Jami** | **~165** |

Test holati: `NODE_ENV=test node tests/run_all.js` — **19 to'plam, 147 tekshiruv, hammasi o'tdi**. Lekin testlar `.env`dagi haqiqiy bazaga yozadi, 3091–3103 portlarda haqiqiy server ko'taradi va `activity.test.js` FK xatosi bilan ham "PASS" beradi (7-bo'lim).

---

## 1. SOZLAMALAR (Settings) — bo'limlar bo'yicha

Sahifa: `views/settings/index.ejs` (1595 qator), API: `src/routes/settings.js` (976 qator). 7 tab: Profil, Tizim tili, Kompaniya, Voronkalar, Jamoa va rollar, Ruxsatlar, Tizim salomatligi.

### 1.1 Profil
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-01 | **High** | `server.js:491`, `server.js:574`, `middleware/auth.js:22-125` | `mustChangePassword` bayrog'i: barcha sahifalar `/settings`ga yo'naltiriladi, lekin `/settings` faqat admin/manager uchun → **operator 403 sahifasida qolib ketadi**, parolini o'zgartira olmaydi. Shu bilan birga `/api/*` bu bayroqni umuman tekshirmaydi — bayroqli foydalanuvchi API orqali hamma ishni qilaveradi | `protect`da bayroqni tekshirish (faqat `/api/settings/profile`, `/api/auth/change-password`, `/logout` ochiq); operator uchun profil sahifasini ochish |
| S-02 | Low | `views/settings/index.ejs:257`, `views/auth/register.ejs:643` | Parol maslahati "Kamida 6 ta belgi"; haqiqiy siyosat (`utils/password.js`) — 8 belgi + katta/kichik harf + raqam + maxsus belgi | Matnni siyosatga moslash; talablarni jonli ko'rsatish |
| S-03 | Low | `settings.js:287-295` | Email o'zgartirishda joriy parol talab qilinadi (to'g'ri), lekin UI buni oldindan aytmaydi — foydalanuvchi faqat xatodan keyin biladi; email formati/uzunligi tekshirilmaydi; `Admin@x.uz` va `admin@x.uz` ikki xil akkaunt (case-sensitive) | UI'da parol maydonini "email o'zgarsa majburiy" deb belgilash; emailni kichik harfga keltirib saqlash va solishtirish |
| S-04 | Info | `auth.js:336`, `settings.js:305` | Parol o'zgarganda boshqa qurilmalardagi WebSocket ulanishlar yopilmaydi (faqat admin PATCH'da yopiladi) | `closeSockets({userId})` chaqirish, joriy sid'dan tashqari |

### 1.2 Tizim tili
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-05 | **Medium** | `views/layouts/header.ejs:81-146`, `views/settings/index.ejs:1483-1495` | "Rus tili" — haqiqiy tarjima emas. 32 so'zlik lug'at bilan butun DOM matni regex orqali almashtiriladi (`MutationObserver` bilan har yangi tugunda). Oqibat: (a) so'z ichida ham almashadi — "Yangilash" → "Новыйlash", "Saqlash" ichidagi hollar; (b) 95% interfeys o'zbekcha qoladi; (c) deals/dashboard sahifalarida yuzlab tugun qo'shilganda sezilarli sekinlashish; (d) tanlov `localStorage`da — qurilma almashsa yo'qoladi | Yoki tabni olib tashlash, yoki haqiqiy i18n: server tomonida lug'at (`uz`/`ru` JSON), `t('key')` helper, til `User.locale`da saqlanadi |

### 1.3 Kompaniya
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-06 | **Medium** | `views/settings/index.ejs:305-309`, `services/currency.js:38`, `header.ejs:24-39` | Valyuta tanlovi (USD/EUR) Premium'da ko'rinadi va saqlanadi, lekin `fmtCur` faqat `multiCurrency` moduli (faqat `selo` tarifida) yoqilganda valyutani hisobga oladi → admin "USD" tanlaydi, hamma joyda so'm ko'rinaveradi | Modul yo'q tarifda selektorni yashirish yoki `fmtCur`ga kompaniya valyutasi belgisini berish |
| S-07 | Medium | `schema.prisma:670`, `settings.js:163-193` | `logoUrl` API'da qabul qilinadi, bazada bor, lekin **interfeysda logo yuklash yo'q**; har sahifadagi `<title>` va topbar "Selo CRM" deb qattiq yozilgan (`companyName` faqat 3 sahifada ishlatiladi) | Logo yuklash (uploads + o'lcham/tur tekshiruvi), brendni `companyName`dan olish |
| S-08 | Low | `settings.js:161-193` | `companyName`, `logoUrl`, `mandatoryFields` tiplari/uzunligi tekshirilmaydi: 1 MB nom, string bo'lmagan qiymat → Prisma 500 + error_logs | `typeof === 'string'`, trim, 120/500 belgi cheklov; `logoUrl` faqat `/uploads/...` yoki `https://` |
| S-09 | Low | `views/settings/index.ejs` (hash ishlovi yo'q), `settings.js:212-213` | Onboarding cheklistidagi `/settings#company`, `/settings#users` havolalari ishlamaydi — sahifa `location.hash`ni o'qimaydi, doim "Profil" ochiladi | `DOMContentLoaded`da `switchTab(location.hash.slice(1))`; tab o'zgarganda hash yangilash |
| S-10 | Low | `settings.js:250-263` | `dashboardLayout` — chegarasiz/tekshirilmagan JSON (1 MB gacha), har foydalanuvchiga har dashboard ochilganda beriladi | Widget kalitlari whitelist'i, ~20 KB cheklov |
| S-11 | Low | `schema.prisma:688`, `schema.prisma:764` | `leadAnalyticsMode`, `attendanceConfig` uchun UI yo'q (ikkinchisi `selo`da kerak) | Kompaniya tabiga qo'shish |

### 1.4 Voronkalar
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-12 | **High** | `routes/pipelines.js:116-135` | Voronka o'chirish: sdelkalar boshqa voronkaga ko'chiriladi, lekin `stageId` eski (o'chirilayotgan) bosqichda qoladi → `stageId=NULL` bo'lib **kanbanda ko'rinmay qoladi** (`deals.js:432-435` `stageId IN` filtri). Bosqichda tarix (`DealStageHistory.toStageId`, Restrict FK) bo'lsa `deleteMany` P2003 bilan yiqiladi — sdelkalar allaqachon ko'chirilgan, tranzaksiya yo'q | Bitta `$transaction`; har sdelkani maqsad voronkaning birinchi bosqichiga xaritalash; tarixni `pipelines.js:219-223`dagidek qayta ishlash; UI'da "qaysi voronkaga?" tanlovi |
| S-13 | Medium | `pipeline.js:73`, `pipelines.js:210` | Bosqich o'chirish himoyasi `deal.count` — u avtomatik `closedPeriodId:null` filtri bilan ishlaydi → yopilgan oydagi sdelkalar sanalmaydi, bosqich o'chirilsa ularning `stageId` null, tarixi o'chadi (`selo` tarifida real) | `...prisma.ALL_PERIODS` bilan sanash |
| S-14 | Low | `pipeline.js:89-91`, `pipelines.js:104-106`, `pipelines.js:72-80` | Qayta tartiblash tranzaksiyasiz (`Promise.all`) → bir xil `order` qiymatlari; admin hech qaysi voronkani default qilmasligi mumkin; yangi voronkaga 5 ta bosqich `kind`siz qattiq yoziladi (`stageKinds.DEFAULT_STAGES` o'rniga) | Tranzaksiya; kamida bitta default majburiy; `DEFAULT_STAGES` ishlatish |
| S-15 | Low | `views/settings/index.ejs` (kartochka ko'rinishi) | `pane-pipelines` DOM'da manager uchun ham bor (tab yo'q, lekin `ccLoad` so'rov yuboradi) | Panelni `isAdmin` ichiga olish |

### 1.5 Jamoa va rollar
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-16 | **High** | `settings.js:462-486`, `schema.prisma:1015-1016`, `schema.prisma:614-615` | **Xodimni o'chirish 500 bilan yiqiladi** agar u Reja (`Plan.creatorId`, majburiy FK, `onDelete` yo'q → Restrict) yaratgan yoki Trello kartasiga izoh (`TaskComment.userId`) yozgan bo'lsa. Tranzaksiya faqat salary/fine/deal.managerId/task.assignedToId ni tozalaydi; P2003 ushlanmaydi | Tranzaksiyaga `plan.updateMany({creatorId→admin})`, `taskComment.deleteMany` qo'shish yoki sxemada `onDelete: SetNull/Cascade`; P2003 → 409 aniq xabar |
| S-17 | Medium | `settings.js:432-437`, `views/settings/index.ejs:1280` | Tahrirlashda email bo'sh yuborilsa (UI doim yuboradi) haqiqiy login-email jimgina `xodim-…@noemail.selo.internal`ga almashadi → foydalanuvchi kira olmay qoladi | Bo'sh email = "o'zgarmagan" |
| S-18 | Low | `settings.js:358-364` | "Oxirgi admin" himoyasi TOCTOU: ikki admin bir vaqtda bir-birini pasaytirsa ikkalasi ham o'tadi → faol admin qolmaydi | Tranzaksiya ichida `SELECT ... FOR UPDATE` yoki qayta sanash |
| S-19 | Low | `views/settings/index.ejs` (users jadvali) | Jadvalda `sipExtension`, `moizvonkiAccount` (ular boshqa sahifalarda), oxirgi kirish vaqti, ruxsatlar soni yo'q; o'chirish `confirm()` bilan, "nega o'chirmaydi" izohi yo'q | Ustunlar qo'shish; xodimni **bloklash**ni o'chirishdan ustun qilish (tarix saqlanadi) |
| S-20 | Low | `initDb.js:170-233` | `DEFAULT_ADMIN_PASSWORD` parol siyosatidan o'tkazilmaydi, birinchi adminga `mustChangePassword` qo'yilmaydi | Validatsiya + majburiy almashtirish |

### 1.6 Ruxsatlar
Katalog (`config/permissions.js`): 13 modul, 37 amal. UI ↔ API shartnomasi mos (`{users:{[id]:{sections,actions}}}`), server katalogga qarab qayta filtrlaydi — bu yaxshi. Lekin katalogdagi bir nechta kalit **hech qayerda tekshirilmaydi**, ya'ni admin ularni yoqib/o'chirib qo'ysa ham hech narsa o'zgarmaydi:

| Kalit | Holat | Joy |
|---|---|---|
| `clients.debt` | **o'lik** — qarz `clients.edit` ostida o'zgaradi | `clients.js:278-340` |
| `nasiya.delete` | **o'lik** — nasiya `DELETE /api/deals/:id` (`deals.delete`) orqali o'chiriladi | `views/nasiya/qarzdorlar.ejs:853` |
| `kpi.edit_salary`, `kpi.fine` | **yetib bo'lmaydi** — `marketing.js:7` butun routerni `requireRole('admin')` bilan yopadi → manager'ga `kpi` bo'limi berilsa sahifa ochiladi, saqlash 403 | `marketing.js:200,236,259` |
| `trello.edit` / `trello.delete` | **qisman** — ustun tartibi, arxivlash, cheklist, izoh, ilova qo'shish/o'chirish ruxsatsiz | `kanban.js:367,850,899-1085` |
| `tasks.edit` | qisman — `/:id/complete` tekshirmaydi (egalik bor) | `tasks.js:553` |
| `extras.*` | `/plans` va `/api/delivery` bo'lim ham, amal ham tekshirmaydi | `server.js:563`, `plans.js:39-100` |
| `warehouse.catalog` | GET tan narxni hammaga qaytaradi | `productCatalog.js:30-61` |
| `clients.create/edit` | `/api/companies` POST/PATCH ruxsatsiz | `companies.js:60,86` |

Qo'shimcha:
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-21 | **High** | `kanban.js:552-623`, `utils/dealAccess.js:21` | Trello orqali vazifa yaratishda `dealId` tekshirilmaydi; `dealAccess` "sdelkada menga biriktirilgan vazifa bo'lsa — kirish bor" deydi → `trello` bo'limi bor operator `POST /api/kanban/tasks {dealId:123}` bilan **begona sdelkani o'qish/tahrirlash/o'chirish huquqini oladi** (AC-01 qayta ochildi) | `tasks.js`dagi `validateTaskInput`/`loadAccessibleDeal`ni kanbanda ham ishlatish |
| S-22 | Medium | `routes/tools.js:268-290`, `views/extra/tools.ejs:156-200` | Tezkor Hub'da **ikkinchi, soxta ruxsatlar matritsasi** (`canDeleteDeals`, `canExportExcel`…) — `tenant.settings`ga yoziladi, hech qayerda o'qilmaydi. Admin "operator sdelka o'chira olmasin" deb belgilaydi va bu ishlaydi deb o'ylaydi | Tabni olib tashlash yoki haqiqiy katalogga ulash |
| S-23 | Medium | `views/layouts/sidebar.ejs:18` vs `middleware/auth.js:189` | Sidebar'dagi ruxsat mantig'i serverdan farq qiladi (`role !== 'operator'` vs `role === 'manager'`); `/extra/drivers`, `/extra/branches` havolalari operatorga ko'rinadi, server 403 beradi; pastki foydalanuvchi kartasi operatorni `/settings`ga (403) yuboradi | Bitta `hasSectionAccess`ni `res.locals`ga berish; havolalarni serverdagi qoida bilan yashirish |
| S-24 | Low | `middleware/auth.js:135-146, 221-232` | `requireRole`/`requireSection` `fetch()` so'roviga HTML 403 sahifa qaytaradi (`Accept: */*`) → frontend `r.json()` "Unexpected token <" | `requirePermission`dagidek `/api` uchun JSON |
| S-25 | Low | `views/settings/index.ejs:1315` | `.perm-col-head` ishlovchisi, `copyToClipboard`, bo'sh `<!-- 5/6/7 -->` bo'limlar — o'lik kod | O'chirish |

### 1.7 Tizim salomatligi (Diagnostika)
| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| S-26 | **Medium** | `diagnostika.js:31`, `services/integrity.js:61,79,107` | Tekshiruv **sog'lom ma'lumotda ham "xato" deydi**: mavjud bo'lmagan `hisoblaKpi` chaqiriladi → filtrsiz `/api/dashboard/kpis`ga tushadi; yetkazib berish voronkasidagi sdelkalarni sanaydi (dashboard sanamaydi); float yig'indini `=== 0` bilan solishtiradi; Kassa formulasini noto'g'ri maydon bilan tekshiradi (F-03) | `resolveDeliveryPipelines`ni ulashish; 0.01 tolerans; bitta `debtSubtracted` maydoni |
| S-27 | Info | `diagnostika.js:127,176` | `/zaxira` yuklab olinadigan JSON'ga `tenant.webhookToken` va xom `tenant.settings` tushadi | Null qilish |

### 1.8 Sozlamalarda umuman YO'Q, lekin to'liq CRM'da bo'lishi kerak
- Zaxira nusxalar boshqaruvi (`/api/settings/backups` bor, UI yo'q — faqat platforma egasi API orqali)
- Audit jurnali ko'rish (audit_logs jadvali yoziladi, interfeys yo'q)
- Bildirishnoma sozlamalari (push/brauzer, qaysi hodisalar, kimga)
- Faol sessiyalar/qurilmalar va "hammasidan chiqish"
- 2FA (hech bo'lmasa admin uchun)
- Ish vaqti / ish kunlari / vaqt zonasi (hozir `Asia/Tashkent` kodda)
- Raqam/sana formati, haftaning birinchi kuni
- Sdelka maxsus maydonlari konstruktori Sozlamalarda emas, Sdelkalar sahifasida ("Ma'lumot sozlash") — topish qiyin
- Xarajat kategoriyalari, KPI sozlamasi, Dashboard joylashuvi — har biri o'z sahifasida, Sozlamalarda markazlashmagan
- Integratsiyalar alohida sahifa (`/integrations`), Sozlamalar sidebar'ida bo'limlar sifatida ko'rinmaydi
- Ma'lumot eksport/import markazi (hozir faqat Excel sdelka/mijoz/nasiya import, tarqoq)
- SMS/xabar shablonlari, tez javoblar
- Lead avtomatik taqsimlash qoidalari (hozir umuman yo'q — 5-bo'lim)

---

## 2. AUTENTIFIKATSIYA VA RUXSATLAR (Sozlamalardan tashqari)

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| A-01 | **Medium** | `settings.js:765, 717-722` | Integratsiyalar sahifasi har ochilganda `wazzupApiKey \|\| instagramAccessToken` **Wazzup24'ga `Bearer` sifatida yuboriladi** → Instagram Direct'gina ulangan kompaniyaning Meta Page tokeni uchinchi tomonga oqadi | `instagram.js:77-81`dagidek faqat 32 belgili kalitni yuborish |
| A-02 | Medium | `settings.js:963-965`, `moizvonkiPoller.js:39` | Moizvonki "Saqlash" so'rovi ichida sinxron poll, timeout'siz `fetch`, 50 tagacha qo'ng'iroq ketma-ket (AI tahlil bilan) → so'rov daqiqalab osiladi | Darhol javob, `setImmediate(pollTenant)`, 5 s timeout |
| A-03 | Low | `settings.js:761-780` | `integrations-status` har ochilishda 2 ta tashqi HTTP (4 s timeout) | 60 s kesh yoki "Tekshirish" tugmasi |
| A-04 | Low | `nasiya.js:412` | `auto-generate-tasks` ruxsatsiz, dedupe `title contains name` | `requirePermission('tasks.create')` |
| A-05 | Low | `instagram.js:1114`, `telegramChat.js:397` | `upload-base64` `*.send` ruxsatisiz — cheksiz ommaviy URL'li fayl yuklash | Ruxsat + kvota |

Yaxshi: `protect` har so'rovda foydalanuvchini qayta o'qiydi, fail-closed; login'da dummy bcrypt, ikki kalitli lockout, captcha; JWT'da faqat `pv`; bitta parol siyosati; platforma egasi va oxirgi admin himoyasi; sirlar API/HTML'ga chiqmaydi; zaxira AES-256-GCM.

---

## 3. CRM YADROSI (sdelka, voronka, mijoz, vazifa)

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| C-01 | **High** | `deals.js:1180-1186` (bulk), `:216-221` (import), `tasks.js:277-285, 449-458`, `deals.js:989` (create), `:1561` (PATCH) | **Sdelka holati 5 xil yo'lda 5 xil hisoblanadi.** Bulk bosqich o'zgarishi won/lost'ni bosqich NOMI ('yutil','100%','rad','otkaz') bo'yicha aniqlaydi (`isWon/isLost` emas), har oddiy bosqichga `status='new'` yozadi, `closedAt`/`stageUpdatedAt` tegmaydi. Import — tarix yo'q, ombor yo'q. PATCH `status:'won'`ni bosqichsiz qabul qiladi. Create won bosqichda `closedAt` qo'ymaydi. Natija: "Shartnoma imzolandi" (isWon=true) bosqichiga 20 sdelka bulk ko'chirilsa bazada `status='new'`, hisobotlar har xil | Bitta `applyStageChange(tx, deal, stage)` servisi — status/closedAt/stageUpdatedAt/tarix/ombor faqat `isWon/isLost/kind`dan; 5 yo'l ham shuni chaqiradi |
| C-02 | **High** | `deals.js:1290, 2105` vs `:1763, 2065`; `warehouseStockService.js:109-117`; `deals.js:1756-1777, 2058-2079, 2102-2116` | **Ombor hisobi yo'lga qarab farq qiladi:** bulk/delete `productColor` bilan, yakka yo'l `resolveStockColor` bilan ishlaydi → kamaytirilgan qator ≠ qaytarilgan qator (rang bo'yicha qoldiq doimiy "suzadi"). Ombor harakati tranzaksiyadan TASHQARIDA, xato faqat logga → won sdelka `stockDecremented=false` bilan qoladi. Atomik himoya yo'q → parallel ikki ko'chirish ikki marta kamaytiradi. Delete avval omborni qaytaradi, keyin o'chiradi — o'chirish yiqilsa qoldiq ikki marta qaytadi | Ombor harakati o'sha `$transaction` ichida; `deal.updateMany({where:{id, stockDecremented:false}})` qulf; `updateMany({where:{stock:{gte:qty}}})` + `count===0` → yetarli emas; kamaytirilgan rangni sdelkaga yozib qo'yish |
| C-03 | **High** | `services/leadService.js:241-248, 399-414, 973-988, 826-878`, `backgroundJobs.js:149-182` | **Lead idempotentligi o'lik kod.** Meta: `notes contains "Meta LeadGen ID"` qidiriladi, lekin create bu matnni yozmaydi. Make/Yuboraman: `"Lead ID:"` qidiriladi, `parseLeadPayload` `notes:null` qaytaradi, `cleanLeadNotes` va boot-job uni o'chiradi. Faqat 5 daqiqalik telefon oynasi ishlaydi → provayder 5 daqiqadan keyin qayta yuborsa ikkinchi sdelka | `Deal.externalLeadId` + `@@unique([tenantId, source, externalLeadId])`, upsert |
| C-04 | **High** | `services/activityService.js:285-312, 334-356` | **Soxta faollik:** bugun sessiya yozuvi bo'lmagan (yoki 0 soniyali) har faol xodim `status:'active'`, kirish "08:52", 7.5–8.2 soat onlayn, `totalActions: 120+idx*45` deb qaytariladi; `totalOffline` hech qachon oshmaydi. Ta'tildagi operator Davomat/KPI'da "🟢 Aktiv 8.2 soat" | `offline` + nollar; INT-03 bilan bir sinf (demo soxtalik) |
| C-05 | Medium/High | `deals.js:1582-1588` | PATCH `stageId`ni tenant tekshiruvidan OLDIN `data`ga yozadi; `stage` null bo'lsa ham update ketadi → boshqa tenant bosqichiga jim havola, mavjud bo'lmagan id → P2003 500 | `if (stageId && !stage) return 400` |
| C-06 | Medium | `deals.js:390, 432-435, 512, 594-598`; `views/deals/index.ejs:1610,1617,3312` | Sdelkalar ro'yxati: `pipelineId` bo'lsa `stageId` filtri ustidan yoziladi (UI doim ikkalasini yuboradi) → **"Bosqich" filtri serverda ishlamaydi**; `totalCount` hisoblanadi, lekin javob oddiy massiv → sahifalash yo'q; xatoda `res.json([])` — baza o'chsa "sdelka yo'q" ko'rinadi; ikkita `id="filterStage"` | Filtrlarni AND qilish; `{data,total,page}` qaytarish; 5xx |
| C-07 | Medium | `deals.js:1565-1567, 1433-1436`; `views/deals/index.ejs:5308` | `createdAt` null/bo'sh kelsa (modal doim yuboradi) jimgina `new Date()` → **tahrirlash sdelka sanasini bugunga ko'chiradi**; admin tekshiruvi faqat truthy qiymatda; ISO aylanishda soniyalar yo'qoladi | null/invalid → tegmaslik; soniya aniqligida solishtirish |
| C-08 | Medium | `deals.js:1506-1764`, `:769-1099` | PATCH/POST ko'p bosqichli yozuvlar tranzaksiyasiz (mijoz, kontakt, sdelka, tarix `.catch(()=>{})`, vazifa, ombor) → qisman holat | `$transaction` |
| C-09 | Medium | `views/deals/index.ejs:5496-5499, 7364` | Drawer har saqlashda `managerId` yuboradi; menejer ro'yxatda bo'lmasa (bloklangan yoki `/api/settings/users` xato) `''` → `null` → **rahbar sdelkani jim bo'shatadi**, operator 403 bilan hech narsani saqlay olmaydi | Faqat o'zgargan maydonni yuborish |
| C-10 | Medium | `tasks.js:381-400, 558-560`, `deals.js:1653`, `kanban.js:725` | `dueDate`ni tozalab bo'lmaydi; `completedAt` faqat Trello'da yoziladi → "bajarilgan vaqt" KPI'si noto'g'ri | Null'ni qabul qilish; hamma joyda `completedAt` |
| C-11 | Medium | `kanban.js:617,712`, `pushService.js:113-172`, `notifications.js:13-20` | `reminderMinutes/reminderSent` saqlanadi, hech qachon o'qilmaydi; eslatma faqat muddat vaqtida, xotiradagi `Set` (restartda hammasi qayta yuboriladi), tenant/`isArchived` filtri yo'q; `/count` har sahifada tenantning BARCHA muddatli vazifasini yuklaydi | `reminderMinutes`ni ishlatish, `reminderSent`ni bazaga; `dueDate <= +24h` filtri; o'qilganlik bazada |
| C-12 | Medium | `deals.js:2384-2389`, `nasiya.js:365`, `deals.js:1539` | `paidAmount` uch joyda uch formula bilan yoziladi (installments POST — `max(existing, schedulePaid)`, pasaymaydi); installments POST "To'lov eslatmasi" bilan boshlangan BARCHA vazifalarni o'chiradi; installment `amount` manfiy bo'lishi mumkin | Bitta `recalcPaidAmount` servisi; vazifalarni `dealId`+marker bo'yicha; validatsiya |
| C-13 | Medium | `leadService.js:35-52, 1090` vs `clients.js`/`deals.js` | Telefon normalizatsiyasi lead qabulida va CRM marshrutlarida farq qiladi → bir odamga ikki mijoz; `contains(last9)` boshqa davlat raqamlarini ham oladi | Normallashtirilgan `phoneE164` + `phoneLast9` ustunlari, indeks; mijoz birlashtirish vositasi |
| C-14 | Medium | `deals.js:1907-1930, 1596, 1823-1858, 366-375`; `pipelines.js:22,43`; `dashboard.js:579-580` | **Nom bo'yicha avtomatika:** voronka nomida "nasiya", bosqich nomida 'yetib','99%','shopir','qayta','javob','desco' qidiriladi — qayta nomlansa jim to'xtaydi; `kind` ustuni aynan shu uchun bor | Hammasini `kind`/bayroqlarga ko'chirish |
| C-15 | Medium | `deals.js:1001-1002, 730-732, 1006, 684-699` | POST: `managerId/ownerId` tenant/faollik tekshiruvisiz; `effectiveSource` o'lik, xom `source` saqlanadi (`'null'` satri); `status` tekshirilmaydi; `Number('1e400')=Infinity` o'tadi → 500 | PATCH'dagi tekshiruvlarni POST'ga ham |
| C-16 | Low | `kanban.js:351-358, 372-379` | Ustun o'chirilsa `targetColumnId`siz vazifalar `columnId=NULL` — taxtadan yo'qoladi; reorder xatolari `.catch(()=>{})` | Majburiy maqsad ustun; tranzaksiya |
| C-17 | Low | `deals.js:2112-2116, 2425`, `clients.js:313` | Sdelka o'chirilsa vazifa ilovalari diskda qoladi, Transport xarajatlari qoladi (hisobotni ifloslaydi); `Client.debt` qo'lda kiritiladigan son, sdelkalardan hisoblanmaydi → "Qarzdorlar" ≠ to'lanmagan sdelkalar | Fayl tozalash; xarajatga FK; qarzni hisoblash |
| C-18 | Low | `deals.js:644` | `GET /:id` 403 (mavjudligini oshkor qiladi), boshqalar 404 | 404 |
| C-19 | Low | `pipeline.js:58`, `kanban.js:242,322,684`, `deals.js:1948-1952`, `tasks.js:223` | `name.trim()` string bo'lmasa 500; `reason` tur/uzunlik tekshiruvisiz; matn maydonlarida uzunlik cheklovi yo'q; kanban qidiruv registrga sezgir | Markaziy validatsiya |
| C-20 | Low | `search.js:97-100`, `leadService.js:882-886`, `utils/pagination.js`, `deals.js:224,298` | O'lik kod: mavjud bo'lmagan `d.clientName/clientPhone` o'qiladi; `sendTelegramNotificationWithRetry` stub; `pagination.js` hech qayerda ishlatilmaydi; `skipped` hech qachon oshmaydi | Tozalash |

Yaxshi: `PATCH /:id/stage` tranzaksiyada qayta o'qiydi, omborni oldin tekshiradi, commit'dan keyin broadcast; `claim` race-safe (`updateMany where managerId:null`); `dealSignals` atomik; `dealPayments` ortiqcha to'lovni bloklaydi; `dealAccess` yagona qoida.

---

## 4. MOLIYA VA TAHLIL

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| F-01 | **High** | `dashboard.js:745`; `views/kpi/index.ejs:608,876,1144`; `views/dashboard/index.ejs:2425`; `periodClose.js:154` | **KPI stavkasi 120 000 qattiq yozilgan**, admin `kpiConfig.perDeal` e'tiborga olinmaydi (server doim `kpiBonus` qaytargani uchun klient fallback'lari ishlamaydi; CSV'da 100 000!). Faqat oy yopish sozlamani oladi → admin 200 000 qo'ysa: jonli KPI 1 200 000, Tarix 2 000 000 — **800 000 so'm farq** | `/kpis`da `kpiConfig.oqi(...)`, `cfg.perDeal`; 3 klient konstantasini o'chirish |
| F-02 | **High** | `dashboard.js:248-282` vs `utils/dateRange.js` | Dashboard'ning o'z `getFilterDates`ida `week` va `last-month` yo'q → `start=end=now` → **"Shu hafta"/"O'tgan oy"da lead, voronka, manba, holat — hammasi 0** (daromad esa boshqa yo'ldan to'ladi) | `getDateRange(filter, req.query)` ishlatish |
| F-03 | **High** | `dashboard.js:362, 575-577, 601`; `views/dashboard/index.ejs:1119-1131`; `integrity.js:107` | **Kassa modali qatorlari jamiga teng emas:** server `netProfit − dealDebt − totalClientDebt` (davr, savdo voronkalari), UI `totalNasiyaRemaining` (butun vaqt, faqat nasiya) ko'rsatadi; Diagnostika shu noto'g'ri maydon bilan tekshiradi → sog'lom bazada "Kassa formulasi xato" | Bitta `debtSubtracted` maydoni, modal va integrity shuni ishlatadi |
| F-04 | **High** | `warehouse.js:173-184, 27-57` | **`GET /api/warehouse` qoldiqni o'chiradi:** nomli varianti bor har mahsulot uchun `oddiy` rangli qatorni `deleteMany` qiladi — `stock` tekshirilmaydi, `WarehouseLog` yozilmaydi, fire-and-forget. "Massajor" oddiy=10, Qora=3 → sahifa ochilishi 10 dona yo'q qiladi. Shu GET ombor nomlarini "Toshkent/Qo'qon ombori"ga qayta yozadi | GET'dan yozuvlarni olib tashlash; bir martalik migratsiya (stock≠0 bo'lsa rad etish) |
| F-05 | High (faqat `selo`) | `dealPayments.js:133`, `periodClose.js:62, 296-310, 385` | Oy yopilgandan keyin o'sha oy sdelkasiga to'lov kiritib bo'lmaydi (404); yagona yo'l `restoreDeal` → sdelka summasi keyingi oyda qayta sanaladi (ikki marta) | Arxiv sdelkaga to'lovga ruxsat; naqd pulni `DealPayment.paidAt` bo'yicha hisobot |
| F-06 | Medium | `deals.js:327-331`, `export.js` | multiCurrency o'chiq (premium) bo'lsa ham `currency:"USD"` saqlanadi → $500 hisobotlarda 500 so'm | Modul yo'q → doim `'UZS'` |
| F-07 | Medium | `dashboard.js:222`, `export.js:197`, `periodClose.js:62` | Xarajat sanasi uch joyda uch xil (`createdAt OR date` / `date` / `createdAt`) → 30-sentabr xarajati 2-oktabrda kiritilsa ikki oyda ham ko'rinadi | Hamma joyda `date` |
| F-08 | Medium | `export.js:292, 312, 337` | Excel "Menejerlar KPI": operatorlar yo'q, won faqat `status:'won'` bilan, jarimalar BARCHA oylar bo'yicha | Barcha faol xodim, `wonDealWhere()`, oy filtri |
| F-09 | Medium | `nasiya.js:375-389` | Nasiya to'lovidan keyin mijoz nomini o'z ichiga olgan BARCHA ochiq vazifalar bajarilgan deb belgilanadi ("Ali" → "Ali…" bo'lgan hammasi) | `dealId/clientId` + marker |
| F-10 | Medium | `dashboard.js:414-418, 1035-1075`; `productCatalog.js:48` | Tan narx sdelkaga 1 marta (dona emas); `parseProduct` "2ta" tahlil qiladi, lekin foyda formulasi ko'paytirmaydi → "Massajor 2ta" 2 000 000 / tan 500 000 → foyda 1 500 000 (aslida 1 000 000) | `Deal.quantity`; ko'paytirish |
| F-11 | Medium | `dashboard.js:1049-1073, 1104-1109` | `parseProduct` bitta kompaniya katalogini qattiq yozadi (`/mini/`→"Massajor mini", `/gaz/`→"Gaz plita Artel Grand", `/3 ta/`→massajor); "Mahsulotlar ulushi" won'ni bosqich nomi kalit so'zlari bilan aniqlaydi | Normallashtiruvchini olib tashlash; `isWonDeal` |
| F-12 | Medium | `dashboard.js:149, 508, 564-577, 409, 478`; `utils/liveUpdate.js` | Dashboard: ~20 so'rov, BUTUN tenant sdelkalari (barcha vaqt) + barcha `callLog` to'liq obyekt, ombor/katalog ikki marta, kesh yo'q; har xarajat/nasiya o'zgarishi hamma ochiq brauzerda `loadDashboard()` → 50 ming sdelkada har ochilish ~100 ming qator | `groupBy/aggregate`; 30–60 s tenant keshi, `notifyDashboard`da bekor qilish |
| F-13 | Medium | `deals.js:1885-1895, 1280-1304, 1762`; `warehouse.js:382-404` | Ombor "tekshir-keyin-yoz" atomik emas; bulk tekshiruvni o'tkazib yuboradi; transfer `parseInt("abc")`ni o'tkazadi → qoldiq manfiy | C-02 bilan bir xil yechim |
| F-14 | Medium | `dashboard.js:875-917, 1024, 1081, 1787…`; `marketing.js:120,206,290`; `delivery.js:107` | Xato → HTTP 200 + nollar/bo'sh (`/kpis` baza o'chganda "savdo yo'q" deb ko'rsatadi; UI faqat `kpis.error`ni tekshiradi, u hech qachon o'rnatilmaydi) | `sendServerError` (5xx), UI'da mavjud "qayta urinish" kartasi |
| F-15 | Medium | `dashboard.js:856, 23` | Manager (KPI bo'limi cheklangan bo'lsa ham) `/api/dashboard/kpis` orqali hammaning oyligi/avans/jarimasini oladi | `kpi` bo'lim tekshiruvi, maydonlarni kesish |
| F-16 | Low | `dashboard.js:451`, `marketing.js:181,249,273` vs `periodClose.js:40` | Jarima oy kaliti UTC (`toISOString`) — 1-sanada 00:00–04:59 Toshkent vaqtida o'tgan oyga tushadi | Mahalliy `monthKey()` |
| F-17 | Low | `nasiya.js:151, 897, 813-855, 219, 183` | `monthsCount` chegarasiz (100 000 qator); `excel-add` `firstPayment>amount`ni rad etmaydi; `update-cell` `deal.amount`ni Σinstallments bilan qayta yozadi (sotuv narxi kichrayadi); `/stats` egalik filtrisiz (operator ro'yxati ≠ statistika); muddati o'tgan — kun o'rtasida | Cheklovlar; validatsiya; `/stats` filtri; `dueDate` kun oxiri |
| F-18 | Low | `schema.prisma` (17 ta Float pul ustuni) | Pul `Float` — yaxlitlash driftı, `===` solishtirishlar | `Decimal(18,2)` yoki tiyin (Int) |
| F-19 | Low | `expenses.js:83-110`, `extra.js` | `amount` NaN/manfiy → 500; kategoriya erkin matn; narx manfiy | Validatsiya |
| F-20 | Low | `delivery.js:96-133` | Yetkazib berish `paidAmount`ni hisobga olmaydi; `collectedAmount` sdelkaga qaytmaydi; qidiruv oxirgi 200 ta sdelka ichida | Hisob; to'liq qidiruv |
| F-21 | Low | `dashboard.js:967, 210` | "hafta" o'qi 7 kun, ma'lumot dushanbadan; `monthlyRevenue` "shu oy YANGILANGAN won" — eski sdelkaga izoh yozsa shu oyga tushadi | Bir xil chegara; `closedAt` |

Yaxshi: `dealStatus.js`/`stageKinds.js` yagona manba (ko'p joyda); `nasiyaPayment.js`, `dealPayments.js`, `periodClose.js`, `currency.js` testlangan va to'g'ri; CSV formula himoyasi + BOM; eksport ownership'ni hisobga oladi; tan narx tahriri admin/manager.

---

## 5. INTEGRATSIYALAR VA XABARLAR

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| I-01 | **High** | `webhook.js:358`, `leadService.js:185-207, 464-468` | **Meta leadlar jim yo'qoladi:** 200 javob qayta ishlashdan oldin; `fetchMetaLeadDetails` timeout'siz, token URL query'da, faqat env'dan (tenant tokeni ishlatilmaydi); xato → `console.error` va tashlab yuboriladi; UI "Webhook faol" deb turadi. Page token eskirsa — kunlab lead yo'q | Kiruvchi hodisani ack'dan oldin saqlash (`{tenantId, leadgenId, raw}`), retry job, `AbortSignal.timeout`, ketma-ket xatoda ogohlantirish |
| I-02 | Medium | `leadService.js:906-926, 1281`; `webhook.js:170-177` | "Test lead" aniqlanadi, lekin davom etadi: tasodifiy `+99899…` telefonli haqiqiy mijoz+sdelka yaratiladi, adminlarga push ketadi; `isTest` hech qachon o'rnatilmaydi | Tranzaksiyadan oldin `return {isTest:true}` |
| I-03 | Medium | `leadService.js:35-148, 1066-1115` | Mijoz dedupe poyga holati: `(tenantId, phone)` unique yo'q → parallel ikki yetkazish ikki mijoz | Unique + upsert yoki advisory lock |
| I-04 | Medium | `leadService.js:1197-1226, 399-414`; `telephonyService.js:178-187` | **Lead avtomatik taqsimlash umuman yo'q** — barcha yangi sdelkalar `managerId=null`, faqat adminlar push oladi | Voronka bo'yicha strategiya (round-robin / eng kam yuk / manba) |
| I-05 | Medium | `telephony.js:33-60`; `telephony/config.js:17`; `baseAdapter.js:18-26`; `genericAdapter.js:13,50` | Telefoniya webhook: faqat path-token; "imzo" — tanaga emas, oddiy sir solishtirish, global env'dan; `callId` default `call_${Date.now()}` (idempotentlik yo'q), `toNumber` default '101'; rate limit yo'q → token oqsa soxta qo'ng'iroqlar KPI/AI statistikasini buzadi | Tenant siri, HMAC-SHA256 `rawBody`, `callId` majburiy, `rateLimiter(120,60000)` |
| I-06 | Medium | `telephonyService.js:274-286` | Operator aniqlash fallback'i: 1–6 raqamli `toNumber` → `User.id` yoki `User.name contains` → extension "7" = 7-id foydalanuvchi | Faqat `sipExtension`/`moizvonkiAccount` |
| I-07 | Medium | `telephonyService.js:347-352`; `aiCallAnalysis.js:61-135`; `telephony.js:870-888` | AI qo'ng'iroq tahlilida xarajat nazorati yo'q: har webhook hodisasida qayta urinadi (20 MB yuklab, Gemini chaqirib), `aiAnalyzedAt` null qolsa cheksiz; concurrency/kvota/timeout yo'q; qo'lda tahlil rate limit'siz | Navbat (1–2 parallel), `aiAttempts/aiLastError`, tenant kunlik kvota, 60 s timeout |
| I-08 | Medium | `aiCallAnalysis.js:88` vs `ai.js:105`, `instagramAiAssistant.js:5` | Qo'ng'iroq tahlili `gemini-1.5-flash` (chat `gemini-3.6-flash`) — eskirgan model ID; 404 → "AI tahlil qila olmadi" | Bitta `GEMINI_MODEL` sozlamasi |
| I-09 | Medium | `moizvonkiPoller.js:30-31, 39-43, 65, 103-106, 126-134` | Poller: overlap himoyasi yo'q, timeout yo'q, kursor orqaga ketishi mumkin; keyin yuklangan audio yozuvlar hech qachon olinmaydi (`from_id > last` + o'sha paytdagi `recording`) | Tenant mutex, 15 s timeout, `WHERE last < new`; oxirgi 2 soat `recordingUrl IS NULL` qayta so'rov |
| I-10 | Medium | `telephony.js:398-431`; `genericAdapter.js:62-70`; `views/integrations/index.ejs:452-470` | **Click-to-call ulanmagan:** `/dial` hech qaysi view'dan chaqirilmaydi; generic adapter so'rov yubormasdan `success:true` qaytaradi; "Qo'ng'iroq qilish URL" maydoni e'tiborsiz | URL shablonini amalga oshirish + kartochkada tugma, yoki maydonni yashirish |
| I-11 | Medium | `backgroundJobs.js:8-37`; `instagram.js:1152`; `telegramChat.js:432` | Chat ilovalari 15 kundan keyin o'chiriladi, xabarlar `/uploads/…`ga ishora qilib qoladi → chat tarixida buzilgan rasmlar | Chat mediani istisno qilish yoki obyekt saqlash (S3/R2) |
| I-12 | Medium | `backgroundJobs.js:100-146` | O'qilmagan hisoblagichlar har 12 soatda nollanadi (oxirgi xabar 24 soatdan eski bo'lsa) — haqiqiy o'qilmaganlar yo'qoladi; hisoblagich mijozga, operatorga emas | `lastReadAt` per user/client |
| I-13 | Medium | `instagramAiAssistant.js:70-85, 143-145, 11, 88` | Instagram avto-javob: ko'rsatma + biznes konteksti + mijoz matni bitta part'da (`systemInstruction` yo'q) → "90% chegirmani tasdiqla" prompt-injection avtomatik yuboriladi; tenant kvotasi yo'q; timeout yo'q | `systemInstruction` + rollar, chiqish filtri, tenant kunlik limit |
| I-14 | Medium | `ai.js:874-885, 1073-1081, 151, 106, 60-79, 993-997` | AI chat: tool-result chaqiruvi, Claude, Gemini timeout'siz; injection filtri inglizcha so'zlar; webhook yozgan `notes` tool natijasi sifatida qaytadi → yozuvchi tool'lar (`create_task`, `assign_delivery_driver`) ishga tushishi mumkin; tenant byudjeti yo'q | Timeout, tool chiqishini ma'lumot sifatida o'rash, yozuvchi tool'larga tasdiq |
| I-15 | Medium | `instagram.js:167, 855, 924, 582, 609, 1265`; `telegramChat.js:173, 205` | Wazzup/Meta chaqiruvlari timeout'siz; `/v3/channels` har safar qayta so'raladi | `AbortSignal.timeout(10000)`, 5–10 daq kesh |
| I-16 | Medium (selo) | `sms.js:260-285, 36-46`; `smsCampaign.js:305-326` | Yakka SMS `smsOptOut`ni tekshirmaydi; Eskiz 429 → har xabar doimiy xato (backoff yo'q); callback token-only, istalgan `providerId` holatini qabul qiladi | Opt-out tekshiruvi; eksponensial backoff + requeue |
| I-17 | Low | `server.js:452-453`; `telegram.js:59-129` vs `telegramChat.js:9-55` | Ikkita Telegram router bir yo'lda — `telegram.js` soyalaydi: `/messages/:clientId` limit'siz, `createdAt` bo'yicha | Dublikatlarni o'chirish |
| I-18 | Low | `instagram.js:954-959, 871-874`; `telegramChat.js:82-106`; `instagram.js:804-830` | `attachmentUrl` ixtiyoriy satr; comment/DM yo'nalishi `notes` matniga qarab; Umnico ilovani yubormaydi, lekin "yuborildi" deb saqlaydi | Regex; kanal turini saqlash; haqiqiy holat |
| I-19 | Low | `telegramMtproto.js:235-272, 295-298, 255` | MTProto watchdog yo'q: ulanish uzilsa `isLive()` true qoladi, restartgacha hech narsa; FLOOD_WAIT yutiladi | Davriy `getMe()`, qayta ulanish |
| I-20 | Low | `pushService.js:115-172` | `setInterval` tozalanmaydi, `notifiedTaskIds` xotirada (restartdan keyin qayta yuboradi), `deal.managerId` select qilinmaydi | `jobIntervals`ga; bazada; select |
| I-21 | Low | `safeFetch.js:70, 75, 88` | Timeout faqat idle; sarlavhalar redirect'da boshqa hostga ketadi | Umumiy deadline; cross-origin'da auth sarlavhasini tashlash |
| I-22 | Low | `webhook.js:148, 213, 350, 629-690` | Lead webhook'larida per-route limit yo'q; Telegram 5xx'da `update_id` dedupe'siz cheksiz qayta yuboradi; Meta catch-all `/:token?` `/telegram`dan oldin | Limit; `update_id` saqlash; marshrut tartibi |
| I-23 | Low | `oneC.js:28, 65`; `oneCExchange.js:32-37, 108-124` | 25 MB sinxron parse (event loop bloklanadi); import qator-qator, tranzaksiyasiz | Worker; `$transaction` |
| I-24 | Low | `settings.js:793-796, 772-776`; `views/integrations/index.ejs:930, 2059` | Status ko'rsatkichlari global env'dan (tenant SIP sozlamasi emas); Yuboraman "ulangan" barcha tenant audit yozuvlarini sanaydi | Tenant sozlamasidan |
| I-25 | Low | `settings.js:839-975`; `telephony.js:292-363` | API kalit o'zgarishlari audit jurnaliga yozilmaydi; kalitlar bazada ochiq (`secretBox` bor, INT-09 qabul qilingan) | `logAudit`; `secretBox` bilan shifrlash |
| I-26 | Low | `telephony.js:88-118, 459-466`; `telephonyService.js:418` | So'rov ishlovchisidan DDL (`call_logs` yaratish, modeldan farqli ustunlar); `hangup` doim `answered`; outbound `sipExtension:'101'` | Olib tashlash; haqiqiy holat |

Yaxshi: tenant-scoped kriptografik webhook tokenlar + almashtirish; Meta HMAC `timingSafeEqual`; `(tenantId, messageId/callId/externalId)` unique'lar; `safeFetch` DNS-vaqt private-IP tekshiruvi; `secretBox` AES-GCM AAD; SMS dvigateli `FOR UPDATE SKIP LOCKED`; AI chat tool-permission scoping REST bilan bir xil; view'larda `escHtml/jsArg/safeUrl` izchil.

---

## 6. FRONTEND / UX / MOBIL

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| U-01 | **High** | `views/deals/index.ejs` (9910 qator / 476 KB, 7123 qator inline JS, 213 funksiya); `views/dashboard/index.ejs` (4269 / 239 KB) | Har tashrifda to'liq qayta yuboriladi, keshlanmaydi, birinchi chizishdan oldin parse qilinadi | Sahifa skriptlarini `public/js/pages/<page>.js`ga (`defer` + `assetVersion`), inline `<style>`ni `public/css/pages/`ga |
| U-02 | **High** | `sidebar.ejs:890-899` vs `server.js:543-544`; `sidebar.ejs:920` vs `server.js:574` | Operatorga ko'rinadigan havolalar server 403 beradi (Shopirlar, Ishonch filiallari, pastki profil kartasi → `/settings`) | S-23 |
| U-03 | Medium | `header.ejs:61, 60-72` | Chart.js (205 KB) har sahifada sinxron, faqat dashboard'da ishlatiladi; 12 shrift fayli (6+6 og'irlik), 4 CSS fayl ~7000 qator render-blocking | Chart.js faqat dashboard; og'irliklarni 400–800 ga qisqartirish; preload |
| U-04 | Medium | `sw.js:15, 30-37, 40` | SW keshi `?v=<timestamp>` bilan kalitlanadi, hech qachon tozalanmaydi → har restartda nusxa ko'payadi (audio ham) | `v`ni kalitdan olib tashlash yoki kesh nomini deploy'ga bog'lash |
| U-05 | Medium | `server.js:514-522`; `topbar.ejs:62, 72, 129` | **Avatar hech qachon ko'rinmaydi:** `requireAuth` sessiya foydalanuvchisini `avatar`siz qayta yozadi | `avatar: true` select'ga |
| U-06 | Medium | `sidebar.ejs:1035-1052` | O'chirilgan modul API'lari uchun `fetch` filtri POST'ga ham soxta `[]` 200 qaytaradi → saqlash "muvaffaqiyatli" ko'rinadi | Faqat GET |
| U-07 | Medium | 20+ view | Har sahifa o'z `escHtml`/`fmtMoney`/`fmtShort`/`fmtDate`/`_toast` nusxasini e'lon qiladi (main.js sahifa skriptlaridan KEYIN yuklanadi), natijalari farq qiladi ("1.2 mln" vs "1.2mln", "UZS" vs "so'm") | Helper'larni `<head>`da `defer` bilan; nusxalarni o'chirish |
| U-08 | Medium | `main.js:182-188`; `kpi:628`; `nasiya:364`; `tasks:1148`; 100+ literal "so'm"/"UZS" | Bir xil summa KPI/Nasiya/Vazifada "12 000 000 UZS", Dashboard/Sdelkada "12 000 000 so'm" | Faqat `fmtCur` |
| U-09 | Medium | `views/instagram/index.ejs:3`; `server.js:549-552` | Instagram view `activePage`ni qattiq yozadi → Direct/Izohlar sub-item hech qachon faol ko'rinmaydi; boshqa 17 view ham hard-code (hozircha ishlaydi) | Marshrutdan o'tkazish |
| U-10 | Medium | `history`, `warehouse`, `attendance`, `kanban`, `dashboard` (jadvallar) | 375 px'da gorizontal o'ramsiz jadvallar sahifani cho'zadi; `mobile.css`da instagram/telegram/warehouse/sms/attendance/history/integrations uchun qoida yo'q | `.table-responsive` o'ram; mobil qoidalar |
| U-11 | Medium | 38 ta icon-only tugma, formalar | `aria-label` 8 marta butun loyihada; label/for juftligi faqat login'da; `--text-tertiary` oq fonda 3.5:1 (AA 4.5 kerak); modallarda `role="dialog"`/focus trap yo'q | A11y o'tish |
| U-12 | Low | ~105 chaqiruv | 40 `alert()`, 9 `prompt()`, ~55 `confirm()` — umumiy modal yo'q | `seloConfirm()/seloPrompt()` |
| U-13 | Low | `tasks/index.ejs:1266`, `kanban/index.ejs:1015` | WebSocket onclose/reconnect yo'q → deploy'dan keyin jonli yangilanish to'xtaydi | Reconnect + "ulanish uzildi" indikatori |
| U-14 | Low | `footer.ejs:56-108` + `activityTracker.js` | Ikki mustaqil "onlayn" heartbeat (20 s va 30 s), ko'rinmas tabda ham | Bittasi, `visibilitychange`da pauza |
| U-15 | Low | `server.js:615-620`; `auth.js:122-130` | Noma'lum URL jim "/"ga; 403 — layout'siz xom HTML | `errors/not-found.ejs`, `forbidden.ejs` |
| U-16 | Low | `base.ejs`, `mobile-bottom-nav.ejs`, `auth/register.ejs` (893), `public/js/notifications.js`, `public/js/charts.js`, `custom.css:2171-2200` | Hech qayerda ishlatilmaydigan 5 fayl; ~35% CSS klasslari ishlatilmaydi; 102 selektor ikki CSS'da takror; 579 `!important` | O'chirish; CSS tokenlarini birlashtirish |
| U-17 | Low | `deals:2127, 2949, 3475, 8335…`; `qarzdorlar:326`; `footer.ejs:33`; `tools.ejs:471` | "Nasiya Desco/Ishonch/Baraka", `desco_debtor_view_mode`, `stage=desco` — bitta mijoz nomlari umumiy mahsulotda | Stage-kind konfiguratsiyasi |
| U-18 | Low | `header.ejs:36`; `topbar.ejs:33, 204-208`; `aiCallAnalysis.js:148` | `theme-color` qorong'i, standart tema och; "10-Avgust, 2026 15:55" statik; "🔒 Yuqori (Encrypted)" dekorativ; mavjud bo'lmagan `/audio/demo-call.mp3` | Tozalash |
| U-19 | Low | `footer.ejs:150-156` | Har sahifada 5 s'dan keyin `Notification.requestPermission()` (foydalanuvchi harakatisiz) | Sozlamalarda tugma |
| U-20 | Low | `server.js:541-542, 548, 564` | `/salaries`, `/salary-kpi`, `/kanban` eski redirectlar; `/design-system` dev palitrasi production'da manager'ga ochiq | O'chirish |

Yaxshi: CSRF yagona manba (fetch injector + cookie-first + sendBeacon `_csrf`); CSP'ga mos, pinlangan CDN; SW HTML/API keshlamaydi, offline sahifa; edition gating 3 darajada; login sahifasi a11y jihatdan to'g'ri; kodda o'tgan xatolar sababi izohlangan.

---

## 7. INFRATUZILMA / MA'LUMOTLAR BAZASI / DEVOPS

| # | Daraja | Joy | Muammo | Tuzatish |
|---|---|---|---|---|
| O-01 | **CRITICAL** | `scripts/prisma-generate.js:30`; `package.json` (`postinstall`, `build`, `prestart`); `Procfile`; `initDb.js:30-39`; `.gitignore:14` | **`prisma db push --accept-data-loss` har deploy'da 3 martagacha (shu jumladan `npm install` build fazasida, eski relizi hali ishlayotganda)**: `shouldPush` `--no-push` berilmasa doim true. `prisma/migrations/` gitignore'da → migratsiya tarixi bo'lishi mumkin emas. Har maydon/model qayta nomlanishi = DROP. Hozir ham: `Deal.contactPhone2` faqat xom SQL'da — har push o'chiradi, `autoMigrateDatabase` bo'sh qayta yaratadi; `user_session_logs` xom CREATE Prisma modelidan farq qiladi | `prisma migrate deploy` + commit qilingan migratsiyalar (release fazasida); `prisma-generate.js` faqat aniq `--push`da; in-process push'ni olib tashlash; xom `ALTER` ro'yxatlarini migratsiyaga ko'chirish |
| O-02 | **High** | `server.js:788-798`; `health.js:32` | Server `listen` qilib, keyin fonda `initializeDatabase()` → jadval/tenant/admin yo'q paytda so'rovlar 500; `/ready` faqat `SELECT 1` → bootstrap paytida "tayyor" deydi; Railway healthcheck yo'q | `listen`dan oldin bootstrap (yoki `/ready`ni bayroqqa bog'lash) + healthcheck yo'li |
| O-03 | **High** | `backupService.js:111-113`; `scripts/backup_database.js:19-54`; `restore_database.js:63-71` | **Kunlik zaxira Railway'da amalda hech qachon ishlamaydi:** `setInterval(24h)` boshlang'ich ishga tushirishsiz — 24 soat ichida har restart taymerni nollaydi. CLI zaxira `./backups`ga (efemer disk); `closedPeriod`, `dealPayment` zaxiralanadi, tiklanmaydi; `warehouse`, `oneCProductMap`, `sms*`, `attendanceRecord`, `exchangeRate`, `audit_logs`, `error_logs` umuman yo'q; restore hech qachon to'liq sxemada sinalmagan | Boot'da zaxira + "oxirgisi 24 soatdan eski" tekshiruvi; `BACKUPS_DIR`; jadval ro'yxatini sxemaga moslash; round-trip test; Railway PITR |
| O-04 | **High** | `backgroundJobs.js:185-214, 149-182, 269-270` | Har boot'da **barcha tenantlar** bo'ylab `(dealId, title)` bir xil bo'lgan ochiq vazifalarning eskisi o'chiriladi (ikki haqiqiy "Qo'ng'iroq qilish" vazifasi → biri yo'q), xato yutiladi; `cleanExistingLeadNotes` barcha `Deal.notes`ni qayta yozadi | Olib tashlash yoki bir martalik, tenant-scoped, loglanadigan migratsiya |
| O-05 | **High** | `scripts/cleanup-deals.js:9-31`, `seed_clean_nasiya_data.js:35-42`, `migrate-data.js`, `finish-migration.js`, `import_driver_fees.js:4-40` | Himoyasiz halokatli skriptlar git'da (4 va 5-id'dan tashqari HAMMA sdelkani o'chiradi; Nasiya bosqichidagi hammasini o'chiradi); ~40 ta haqiqiy telefon raqami (PII) commit qilingan | O'chirish; tarixdan PII tozalash |
| O-06 | **High** | `tests/run_all.js`, `tests/accessControl.test.js:21-37`, `tests/integration.test.js:24-110` | Testlar `.env`dagi bazaga yozadi (`tenantId:1`!), 3091–3103 portlarda haqiqiy server ko'taradi (`NODE_ENV=development` → db push + seed + O-04 ishga tushadi); production bazaga qarshi hech qanday himoya yo'q | `TEST_DATABASE_URL` majburiy (`_test` tekshiruvi), har to'plam o'z tenant'i, tasodifiy port, `NODE_ENV=test` bootstrap'siz |
| O-07 | **High** | `database.js:468-476` vs `server.js:862-887, 855-859` | Ikkita SIGINT ishlovchisi poyga qiladi (`database.js` darhol `exit(0)`); `uncaughtException` → `handleShutdown` → **exit 0** (crash toza chiqishdek ko'rinadi); `wss` va pg session pool yopilmaydi | Bitta yo'l; crash'da nolmas kod; hammasini yopish |
| O-08 | Medium | `schema.prisma` | Sxema sifati: 17 ta pul ustuni `Float`; `Plan.creator`, `TaskComment.user`, `DealStageHistory.toStage` `onDelete`siz (Restrict → 500); `CompanySettings`da `@@unique([tenantId])` yo'q (5 create joyi, ~89 `findFirst` — parallel birinchi saqlash dublikat qator); `ClosedPeriod/DealPayment/ErrorLog.tenantId` FK'siz; `Deal.status/tariff/(tenantId,stageId)`, `Task.(tenantId,completed,dueDate)`, `CallLog.(tenantId,createdAt)`, `*Message.(clientId,timestamp)` indekslari yo'q; 14 ta JSON `String` ustuni (`Json` bo'lishi kerak); ishlatilmaydigan modellar: `Subscription`, `Invoice`, `InstagramAccount`, `Activity`, `UserActivityLog`; `User.name` vs `fullName`, `Deal.title` = `productName` | Migratsiya rejasi (bosqichma-bosqich) |
| O-09 | Medium | `package.json`, `src/config/supabase.js`, `webhook.js:8`, `leadService.js:3` | Ishlatilmaydigan bog'liqliklar: `joi`, `express-rate-limit` (0 require), `@supabase/supabase-js` (`https://example.supabase.co`ga klient yaratadi, `global.WebSocket`ni o'rnatadi, 0 chaqiruv); `npm audit`: 3 high (faqat `nodemon → chokidar → braces`, dev); eskirgan major'lar: express 4→5, prisma 5→7, helmet 7→8, ejs 3→7 | O'chirish; yangilash rejasi |
| O-10 | Medium | `server.js:371`; 396 `console.*` | Har so'rov `console.log`, daraja/JSON yo'q, so'rov davomiyligi yo'q, metrika yo'q; `unhandledRejection` xom Promise'ni loglaydi | pino, production'da so'rov logini o'chirish |
| O-11 | Medium | `.env.example` vs kod | 36 ta env o'zgaruvchi kodda bor, hujjatda yo'q (`APP_URL`, `DB_POOL_SIZE`, `DEFAULT_ADMIN2_*`, `FORCE_ADMIN_RESET`, `SMS_*`, `TELEPHONY_SIP_*`, `META_*`, `GROQ_API_KEY`…); CORS'da `selo.up.railway.app` soxta domen; `SESSION_SECRET` `secretBox` zaxira kaliti → uni almashtirish Telegram sessiyalarini buzadi | Sinxronlash; alohida `DATA_ENCRYPTION_KEY` majburiy |
| O-12 | Medium | `moizvonkiPoller`, `pushService`, `kunlikTekshiruv`, `db-migrate.js:11,317`, `initDb.js:253-266`, `sequenceSync.js:24` | Fon ishlarida in-flight himoya yo'q; sequence sync har boot'da ikki marta; `performNuclearClear` mavjud bo'lmagan `"Notification"`, `"AuditLogRaw"` jadvallarini TRUNCATE qiladi → doim xato, `session`/`audit_logs` tozalanmaydi | Tuzatish |
| O-13 | Low | `backups/` (8 ta ochiq JSON + 3 bcrypt hash), `test*.js`, `trigger_test_lead.js`, `walkthrough.md`, `.claude/launch.json` (`desco-crm`), `START_SERVER.command` | Repo tozaligi; SCANS.md'da o'chirish buyurilgan ochiq zaxiralar hali bor | O'chirish |
| O-14 | Low | `README.md`, `SECURITY.md §10, §13.1`, `ARCHITECTURE.md §3.1`, `SCANS.md`, `DATA-INVENTORY.md §1.3` | Hujjatlar koddan orqada (9→19 test to'plami, "0 vulnerabilities", fon ishlar ro'yxati, env jadvali, `DIRECT_URL` majburiy emas, zaxira joyi) | Yangilash |

Yaxshi: `_guard.js` uch darajali himoya asosiy seed/reset skriptlarida; zaxira kriptografiyasi to'g'ri (AES-256-GCM, scrypt, per-file salt/IV); `database.js` auto-heal `tenantId`/`where`ni hech qachon kesmaydi (testlangan); xom-SQL jadvallar sxemaga qo'shilgan; production'da sir yo'q bo'lsa ishga tushmaydi; `xlsx` lockfile'da integrity bilan.

---

## 8. KO'NDALANG MAVZULAR (nega bu xatolar paydo bo'lgan)

1. **Bitta mantiq — ko'p nusxa.** Sdelka holati (5 yo'l), `paidAmount` (3 formula), sana filtri (dashboard o'z versiyasi vs `dateRange.js`), xarajat sanasi (3 maydon), oy kaliti (UTC vs mahalliy), ruxsat qoidasi (sidebar vs server), pul formatlash (6 variant), escaper (20 nusxa). **Yechim:** har biri uchun bitta servis/helper, qolganlarini o'chirish.
2. **Nom bo'yicha avtomatika.** Bosqich/voronka/mahsulot nomidagi kalit so'zlar ("desco", "nasiya", "yutil", "99%", "/mini/") — mijoz qayta nomlasa jim buziladi. `kind` ustuni va `stageKinds.js` aynan shu uchun bor, lekin 15+ joy hali nomga qaraydi.
3. **Xatolarni yutish.** `catch → res.json([])`/`{...0}`/`.catch(()=>{})` — baza o'chganda "ma'lumot yo'q" ko'rinadi; fon ishlari jim yiqiladi; tarix `.catch(()=>{})` bilan yo'qoladi.
4. **Tranzaksiyasiz ko'p bosqichli yozuvlar** va **atomik bo'lmagan tekshir-keyin-yoz** (ombor, oxirgi admin, mijoz dedupe, bosqich tartibi).
5. **Demo soxtaligi ishlab chiqarishda.** Faollik ko'rsatkichlari (C-04), "test lead" (I-02), `parseProduct` katalogi (F-11) — INT-03 bilan bir sinf.
6. **Ishlab chiqarishda sxemani `db push --accept-data-loss` bilan boshqarish** — barcha ma'lumot xavfining ildizi.
7. **Sozlama bor — ishlatilmaydi.** `kpiConfig.perDeal`, `reminderMinutes`, `clients.debt`/`nasiya.delete`/`kpi.*` ruxsatlari, Tezkor Hub ruxsatlari, `logoUrl`, "Qo'ng'iroq qilish URL", valyuta tanlovi.

---

## 9. "MUKAMMAL CRM" UCHUN YETISHMAYOTGAN IMKONIYATLAR

**Sotuv:** lead avtomatik taqsimlash (round-robin/yuk/manba) + SLA ogohlantirish; sdelka qatorlari (mahsulot × miqdor × narx); maydon darajasidagi o'zgarishlar tarixi (eski → yangi); soft-delete/tiklash; optimistik qulf (ikki operator bir kartochkani ustma-ust yozadi); haqiqiy server sahifalash (hozir 5000 cheklov + klient filtri); mijoz birlashtirish; normallashtirilgan telefon ustuni.

**Moliya:** naqd-asosli hisobot (`DealPayment.paidAt` bo'yicha); qisman bo'lib to'lash (installment `paid` boolean); qarzdorlik yoshi (30/60/90) va mijoz vipiskasi; qaytarish/kredit-nota; FIFO/o'rtacha tan narx, inventarizatsiya; byudjet vs fakt; oylik daftar (davrlar, to'lov yozuvlari, KPI pog'onalari); yopilgan oyga orqaga sana bilan yozuvni bloklash; pul o'zgarishlari audit izi.

**Integratsiyalar:** kiruvchi hodisalar ombori + dead-letter + replay; haqiqiy job queue (retry/backoff/circuit breaker), multi-instance leader lock; click-to-call UI + kiruvchi qo'ng'iroq oynasi; chat: per-user o'qilganlik, cursor pagination, suhbatni operatorga biriktirish/uzatish, tayyor javoblar, qidiruv; yetkazilganlik/o'qilganlik statuslari; WhatsApp/Messenger (Wazzup qo'llaydi); Telegram bot kiruvchi chat; media S3/R2; integratsiya salomatlik paneli (oxirgi webhook, xatolar, token muddati, AI xarajati); kalitlarni shifrlash + audit.

**Platforma:** haqiqiy i18n; bildirishnomalar jadvali + eslatma rejalashtiruvchi; audit jurnali UI; zaxira UI; sessiyalar/qurilmalar; 2FA; 403/404 sahifalar; a11y; mobil chat sahifalari.

---

## 10. TUZATISH REJASI (tavsiya etilgan tartib)

### 0-bosqich — darhol (1–2 kun, ma'lumotni himoya qilish)
1. **O-01** `prisma-generate.js`: push faqat `--push`da; `postinstall`/`build`da push yo'q; in-process push o'chirish. `prisma/migrations/`ni gitignore'dan chiqarib, hozirgi holatdan baseline migratsiya yaratish, `prisma migrate deploy`ga o'tish.
2. **F-04** `GET /api/warehouse`dan `deleteMany` va nom qayta yozishni olib tashlash.
3. **O-04** `cleanupDuplicateTasks`/`cleanExistingLeadNotes`ni boot'dan olib tashlash.
4. **O-03** Zaxirani boot'da ishga tushirish + jadval ro'yxatini moslash; CLI zaxira `BACKUPS_DIR`ga.
5. **O-05, O-13** Himoyasiz skriptlar, PII, ochiq zaxira JSON'lar, root `test*.js`ni o'chirish.
6. **O-06** Testlarni `TEST_DATABASE_URL` bilan himoyalash.

### 1-bosqich — hisob-kitob to'g'riligi (1 hafta)
7. **F-01** KPI stavkasi sozlamadan; klient konstantalarini o'chirish.
8. **F-02** Dashboard filtri `dateRange.js`dan.
9. **F-03, S-26** Kassa — bitta `debtSubtracted`; Diagnostika tolerans + delivery voronka istisnosi.
10. **F-07, F-16** Xarajat sanasi va oy kaliti yagona.
11. **C-01** `applyStageChange` servisi — 5 yo'l shuni chaqiradi.
12. **C-02, F-13** Ombor harakati tranzaksiya ichida, atomik `updateMany` qulf.
13. **C-04** Soxta faollikni olib tashlash.
14. **F-08** Excel KPI varag'i.
15. **C-12** `paidAmount` bitta servis.

### 2-bosqich — xavfsizlik va ruxsatlar (3–4 kun)
16. **S-01** `mustChangePassword` API'da + operator uchun yo'l.
17. **S-21** Kanban `dealId` tekshiruvi.
18. **S-16, O-08 (qisman)** Xodim o'chirish FK; `onDelete` qoidalari.
19. **1.6-jadval** O'lik/yetib bo'lmaydigan ruxsat kalitlari (`clients.debt`, `nasiya.delete`, `kpi.*`, `trello.*`, `extras.*`, `companies`, `product-catalog`).
20. **S-22** Tezkor Hub soxta matritsasini olib tashlash.
21. **S-23, U-02, S-24** Sidebar ↔ server ruxsat mosligi; `/api` uchun JSON 403.
22. **A-01** Meta token Wazzup'ga ketmasin.
23. **I-05, I-06** Telefoniya webhook HMAC + attribution.

### 3-bosqich — integratsiyalar barqarorligi (1 hafta)
24. **C-03, I-01, I-02, I-03** `externalLeadId` unique; kiruvchi hodisa ombori + retry; test lead; mijoz upsert.
25. **I-04** Lead avtomatik taqsimlash.
26. **I-07, I-08, I-13, I-14, I-15** AI timeout/kvota/navbat; model ID; prompt injection himoyasi.
27. **I-09, I-12, I-11** Poller mutex; o'qilmaganlik `lastReadAt`; chat media saqlash.
28. **I-10** Click-to-call (yoki maydonni yashirish).
29. **O-07, O-12** Shutdown, fon ishlar in-flight himoya.

### 4-bosqich — Sozlamalar va UX (1–2 hafta)
30. **S-05** "Tizim tili": haqiqiy i18n yoki olib tashlash.
31. **S-06, U-08, U-07** Valyuta/pul formatlash yagona; helper'lar `<head>`da.
32. **S-07, S-09, S-11, S-19, 1.8** Logo, hash-tab, yetishmayotgan sozlama UI'lari (zaxira, audit, bildirishnoma, sessiyalar).
33. **S-12, S-14** Voronka o'chirish tranzaksiya + maqsad tanlovi.
34. **U-01, U-03, U-04** Sahifa skriptlarini ajratish; Chart.js faqat dashboard; SW kesh.
35. **U-05, U-09, U-13, U-15, U-16, U-20** Avatar, activePage, WS reconnect, 403/404 sahifalar, o'lik fayllar, eski marshrutlar.
36. **U-12, U-11, U-10** Umumiy confirm/prompt modal; a11y; mobil jadvallar.
37. **C-14, U-17, F-11** Nom-asosli avtomatikani `kind`ga ko'chirish; "Desco" nomlarini kod­dan chiqarish.

### 5-bosqich — sxema va platforma (rejalashtirish)
38. **O-08** `Float → Decimal`, `CompanySettings` unique, indekslar, `Json` ustunlar, ishlatilmaydigan modellar.
39. **O-09, O-10, O-11, O-14** Bog'liqliklar, loglash, env/hujjat sinxron.
40. **F-10, 9-bo'lim** `Deal.quantity`, sdelka qatorlari, naqd hisobot, eslatma rejalashtiruvchi, bildirishnomalar jadvali.

---

## 11. YAXSHI QILINGAN JIHATLAR (saqlab qolish kerak)

- Xavfsizlik poydevori: sessiya/CSRF/CSP/CORS/WS autentifikatsiyasi, IDOR himoyasi, SSRF (`safeFetch`), sirlar API'ga chiqmaydi, zaxira shifrlash, parol siyosati — avvalgi audit sifatli bajarilgan.
- Edition (tarif) mexanizmi uch darajada izchil; `sync-edition.js` toza daraxt talab qiladi.
- `database.js`: "ochiq davr" filtri markazlashgan; auto-heal `tenantId`/`where`ga tegmaydi (testlangan).
- `dealStatus.js`/`stageKinds.js`/`dealAccess.js` — to'g'ri yo'nalish, faqat hamma joyda ishlatilishi kerak.
- Moliyaviy servislar (`nasiyaPayment`, `dealPayments`, `periodClose`, `currency`) o'ylangan va testlangan.
- SMS dvigateli (claim/lock/resume), MTProto xavfsizligi, AI chat tool scoping — senior darajada.
- 19 to'plamli HTTP darajasidagi regressiya testlari (ularni faqat izolyatsiya qilish kerak).
- Kodda o'zbekcha izohlar o'tgan xatolar sababini tushuntiradi — institutsional xotira.

---

## 12. BAJARILISH HOLATI (2026-10-22)

Branch: `phase1-finance-core` (0-bosqich commitlarini ham o'z ichiga oladi) va
`cleanup/repo-hygiene` (worktree `SELO-cleanup-wt`). Har bosqichdan keyin to'liq
test to'plami: 20 suite, 157 PASS / 0 FAIL.

| Bosqich | Holat | Commitlar | Izoh |
|---|---|---|---|
| 0 — ma'lumotni himoya | ✅ | cf6eafa, 4467b8a, cb90c9b, ac041e1 | O-01 migratsiyalar versiyalandi, F-04, O-04, O-03 |
| 0 — repo tozalash | ✅ (alohida branch) | ca10e04 | O-05, O-09, O-11, O-13, U-16; `backups/*.json` diskdan qo'lda o'chirilishi kerak |
| 1 — hisob-kitob | ✅ | 7e4d90f, 35a782e, 74c213f, 9db4f45 | F-01..F-08, F-16, C-01, C-02, C-04, C-12, `services/dealStage.js` |
| 2 — xavfsizlik/ruxsatlar | ✅ | d24a705 | A-01, S-16, kanban/clients/catalog/plans ruxsatlari, mustChangePassword |
| 3 — integratsiyalar | ✅ | c60b618 | lead idempotentligi (`externalLeadId`), avtomatik taqsimlash, AI/telefoniya/chat timeout va navbatlar |
| 4 — Sozlamalar/UX | ✅ | 7396e22 | `Pipeline.kind`, brending/logo, soxta i18n o'chirildi, 403/404, WS qayta ulanish, Desco/Ishonch/Baraka istisnolari yo'q |
| 5 — sxema/platforma | 🟡 qisman | 6ce7959, e5676a7 | `CompanySettings` unique + upsert, `Deal.quantity` (F-10), indekslar, 4 ishlatilmaydigan jadval o'chirildi, production so'rov logi o'chiq |
| **Trunk birlashtirildi** (2026-12-03) | ✅ | branch `trunk/merge-baza` (merge `baza/main` c837023 → `phase1-finance-core` 7293af7) | Baza (`SELO-TARIFLARI-OXIRGI-VERSIYA`) ning 20 commiti — sayt formasi (`siteForm.js`, manba "Sayt orqali"), oy avtomatik yopilishi (`runAutoClose`/`repairAutoPeriods`), kunlik Telegram hisobot (`dailyReport*.js`), "Ma'lumot sozlash", `deals.view_all`, operator kunlik leadlar, presence tuzatishi — audit arxitekturasi ustiga: bosqich o'tishi faqat `dealStage.applyStageTransition`, `deliveryPipelineIdSet` (Pipeline.kind), tarif tekshiruvi HAR TENANT uchun (`hasModule('history'/'dailyReport', tenant)`, sayt kaliti egasi tenantdan), `db push`/xom ALTER yo'q — bazaning 8 ustuni `20261203000000_base_features_merge` migratsiyasi (IF NOT EXISTS: eski bazalarda ustun bor). Testlar: 28 to'plam, bo'sh bazada yashil (`run_all` endi `initializeDatabase()` bilan boshlanadi). |

**Qolgan ishlar (5-bosqich davomi va 9-bo'lim):**
- O-08: `Float → Decimal` (24 pul ustuni — alohida migratsiya rejasi, barcha arifmetika `Number()` bilan), JSON `String` ustunlarini `Json`ga o'tkazish, `onDelete` qoidalari (`Plan.creator`, `TaskComment.user` — hozir ilova darajasida hal qilinadi).
- O-10: pino/strukturali loglash; O-12: `initDb.performNuclearClear` dagi mavjud bo'lmagan jadvallar; `src/db-migrate.js` (hech qayerdan chaqirilmaydi) ni olib tashlash.
- I-19 MTProto watchdog, I-10 click-to-call UI, haqiqiy i18n, kiruvchi webhook hodisalar ombori.
- ~~SaaS: build-vaqt `EDITION` o'rniga tenant darajasidagi tarif, o'z-o'zidan ro'yxatdan o'tish va demo tenant seed~~ — ✅ bajarildi (branch `phase1-finance-core`): `Tenant.plan/trialEndsAt/isDemo`, `/register`, `src/services/registration.js`, `demoSeed.js`, `src/middleware/trial.js` (402), Sozlamalar → Tarif, `tests/saas-registration.test.js` (21 suite). Qolgan: tarifni to'lov bilan faollashtirish (hozir qo'lda — Selo jamoasi), fon vazifalarini tenant tarifi bo'yicha yoqish.
