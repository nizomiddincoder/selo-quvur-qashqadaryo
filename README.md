# Selo — quvur ishlab chiqarish mijozi (Qashqadaryo) uchun moslashtirilgan

Asos: `SELO-FULL.1.5` **trunk/merge-baza** (Express, EJS, Prisma, PostgreSQL). Mijoz uchun **bitta kompaniya** rejimi:
`CLIENT_PLAN=quvur` (1-korxona tarifi), `/register` yopiq (`ALLOW_REGISTRATION=true` bilan ochiladi).

## Quvur moduli
- Servislar: `src/services/pipe/` (production, sales, sms, bot, reports, importer, notify, settings) — Prisma, `tenantId` har so'rovda.
- API: `src/routes/pipe.js` → `/api/quvur/*`. Sahifalar: `views/quvur/index.ejs` + `public/js/quvur.js` → `/quvur/savdo|ombor|kirim|ishlab|qarz|xarajat|hisobot|xodim|import|sozlama`.
- Savdo Selo sdelkasi (`Deal`) sifatida saqlanadi: to'lovlar `DealPayment`, nasiya `Installment` (Selo'ning `nasiyaSchedule`, `dealPayments`), shuning uchun Tahlil/Nasiya/Tarix sahifalari ishlayveradi.
- Xodimlar `User.staffOnly` (tizimga kirmaydi); Telegram botda Keldim/Ketdim → `AttendanceRecord` (Selo `/attendance` sahifasi).
- SMS: Selo `eskiz.js` (kalitlar Sozlamalar → Integratsiyalar), muddatdan keyin bir marta, matn/vaqt `PipeSetting`da.
- Migratsiyalar: `prisma/migrations/20261216000000_quvur_core`, `20261217000000_pipe_settings`. Yangi model → `src/config/backupTables.js` ga ham qo'shing (test tekshiradi).

## Lokal ishga tushirish (Postgres o'rnatish shart emas)
```
npm install
npm run dev:local     # o'rnatilgan PostgreSQL + migratsiya + server -> http://localhost:3100  (.env: DEFAULT_ADMIN_EMAIL / DEFAULT_ADMIN_PASSWORD)
npm run seed:demo     # demo: 5 quvur turi, 3 xomashyo, 4 klient, 10 savdo (2 nasiya) — `dev:local` to'xtatilgan bo'lsin
npm run test:local    # Selo'ning hamma testlari + quvur testlari (alohida baza, port 54330). 3100-port bo'sh bo'lsin!
```
Birinchi kirishda parolni almashtirish talab qilinadi (Selo qoidasi).
Windows'da eng osoni: `ISHGA_TUSHIRISH.bat` ni ikki marta bosing (to'xtatish: Ctrl+C).

## Railway'ga joylash (demo bilan)
1. Railway → New Project → Deploy from GitHub repo → shu repo.
2. Shu loyihaga `+ New → Database → PostgreSQL` qo'shing (servis nomi `Postgres` qolsin).
3. Ilova servisi → Variables → Raw Editor: `.env.example` ni to'liq qo'ying va bo'sh qiymatlarni to'ldiring
   (sirlar, admin login/parol, `PUBLIC_BASE_URL`).
4. Settings → Networking → Generate Domain. Ixtiyoriy: Volume qo'shing, mount path `/data`.
5. Deploy: migratsiya → demo (`SEED_DEMO=true` va baza bo'sh bo'lsa) → server (`railway.json`).
   Haqiqiy ishga o'tishda `SEED_DEMO=false` va Postgres'ni qayta yarating (demo o'chadi).

---
# Selo CRM — Premium tarifi

Bitta korxona uchun to'liq CRM: sotuv, moliya, ombor, aloqa kanallari,
HR va sun'iy intellekt — barchasi bitta boshqaruv panelida.

> Bu uch tarifdan biri. Kod uchalasida bir xil; farq faqat
> `src/config/edition.js` faylida — qaysi modullar yoqilganida.
>
> SaaS rejimi: tarif har korxona uchun alohida (`Tenant.plan`), `EDITION` esa
> build zaxirasi. Yangi korxona `/register` orqali 14 kunlik demo (Standart
> tarif, ixtiyoriy namuna ma'lumotlar) ochadi; muddat tugagach tizim faqat
> o'qish rejimiga o'tadi (Sozlamalar → Tarif). Batafsil: `docs/audit/ARCHITECTURE.md` §2.

## Imkoniyatlar

**CRM yadrosi**
- Sotuv voronkasi (Kanban), bosqichlarni o'zingiz sozlaysiz
- Sdelka kartochkasi — izohlar, vazifalar, bosqich tarixi, qo'ng'iroqlar
- Mijozlar bazasi va global qidiruv
- Vazifalar — muddat, sdelkaga bog'lash, avtomatik eslatmalar

**Moliya**
- **Nasiya** — bo'lib to'lash jadvali, to'lovlar, qolgan qarz
- **Qarzdorlik** — mijozlar qarzi alohida nazoratda
- **Xarajatlar** — kategoriyalar, sdelkaga bog'langan transport xarajati
- **Oylik & KPI** — baza oylik, sotuvga qarab KPI bonusi, jarima, avans
- **Tahlil zanjiri**: Zakazlar − Tan narx − Harajat = **Sof foyda**,
  Sof foyda − Nasiya − Qarzdorlar = **Kassa**

**Ombor**
- Bir nechta ombor, qoldiq, ombordan omborga ko'chirish
- Mahsulot katalogi va tan narx
- Sdelka "yutilgan"ga o'tganda zaxira kamayadi, rad etilsa qaytadi

**Aloqa va integratsiyalar**
- Instagram Direct, Telegram — mijoz kartochkasiga bog'langan
- **IP-telefoniya** — OnlinePBX, Sipuni, Zadarma, Mango Office,
  Asterisk/FreePBX yoki universal webhook; Moizvonki (Android, ovoz yozuvi)
- Wazzup24, 1C:Enterprise, Yuboraman.uz

**Qo'shimcha**
- **Selo AI** — qo'ng'iroq tahlili, xabarlarga javob, yordamchi
- **Trello** — jamoaviy vazifa taxtasi
- Shopirlar va ishonch filiallari
- Tezkor Hub — audit jurnali, avtomatik taqsimot, tozalash vositalari

**Boshqaruv**
- Ruxsatlar — har bir xodim uchun bo'lim va amal darajasida
  (13 modul, 37 ta alohida amal); "Barcha xodimlarning sdelkalarini
  ko'rish" (`deals.view_all`) alohida ruxsat
- Real vaqtda yangilanish (WebSocket)
- **Sayt formasi** — saytdagi ariza CRM'ga "Sayt orqali" manbali lid bo'lib
  tushadi (Sozlamalar → Integratsiyalar → Sayt; ochiq kalit, domen cheklovi)
- **Tarix — oy avtomatik yopiladi** har oyning 1-kuni (ishlanmagan leadlar
  voronkada qoladi; admin qayta ochsa shu oy qayta yopilmaydi)
- **Kunlik hisobot → Telegram** — bosqichlar tong/kech, xodimlar faolligi,
  mijozlar fikri; belgilangan soatda bir marta ('selo' tarifi)
- **Tarif TENANT darajasida** (`Tenant.plan`: basic | pro | premium | selo),
  14 kunlik sinov bilan `/register`; sinov tugasa faqat o'qish rejimi (402)

> **Yagona trunk.** 2026-12-03 dan boshlab bu repo — Selo CRM'ning yagona
> manbasi: ilgari alohida ketgan "baza" chizig'i (sayt formasi, avtomatik oy
> yopilishi, kunlik hisobot) va audit/SaaS chizig'i (migratsiyalar, tenant
> tarifi, ro'yxatdan o'tish) birlashtirildi. Mijozlar alohida repo bilan emas,
> **shu koddan `Tenant.plan` bilan** deploy qilinadi. Deploy — faqat
> migratsiya bilan (`scripts/migrate-deploy.js`), `db push` yo'q.

## Texnologiya

Node.js 20 · Express · EJS · PostgreSQL · Prisma ORM · WebSocket (ws)

## Ishga tushirish (lokal)

```bash
npm install
cp .env.example .env      # qiymatlarni to'ldiring
npm start
```

`prestart` bosqichida `scripts/migrate-deploy.js` ishlaydi: `prisma migrate deploy`
`prisma/migrations/` dagi commit qilingan migratsiyalarni bazaga qo'llaydi
(bo'sh bazada hammasini yaratadi). `db push` hech qayerda ishlatilmaydi.

Sxemani o'zgartirish tartibi:

```bash
# 1) prisma/schema.prisma ni tahrirlang
# 2) migratsiya yarating (lokal bazaga ham qo'llaydi) va uni commit qiling
npm run db:migrate:dev -- --name <qisqa_nom>
# holatni tekshirish
npm run db:migrate:status
```

## Testlar

```bash
NODE_ENV=test node tests/run_all.js
```

28 ta to'plam (HTTP darajasidagi regressiya testlari: sdelka bosqichlari, nasiya
to'lovlari, oy yopish, zaxira/tiklash round-trip, telefoniya webhook'lari, SaaS
tenant izolyatsiyasi, sayt formasi, kunlik hisobot/Telegram, `deals.view_all`
va h.k.). Testlar `.env` dagi bazaga ulanadi — faqat lokal yoki alohida test
bazasida ishga tushiring (bo'sh baza ham bo'ladi: `node scripts/migrate-deploy.js`
sxemani yaratadi, `run_all` tenant/admin bootstrap'ini o'zi qiladi). Sxema
o'zgarsa avval `npm run db:migrate:dev -- --name <nom>` bilan migratsiya yarating.

## Muhit o'zgaruvchilari

Majburiy:

| O'zgaruvchi | Izoh |
|---|---|
| `DATABASE_URL` | PostgreSQL ulanish satri |
| `DIRECT_URL` | Odatda `DATABASE_URL` bilan bir xil |
| `SESSION_SECRET` | Sessiya kaliti — tasodifiy 64 belgi |
| `JWT_SECRET` | JWT kaliti — tasodifiy 64 belgi |
| `DEFAULT_ADMIN_EMAIL` | Birinchi admin (baza bo'sh bo'lsa yaratiladi) |
| `DEFAULT_ADMIN_PASSWORD` | Birinchi admin paroli |

Ixtiyoriy: `NODE_ENV`, `PORT`, `DATABASE_SSL`, `CORS_ORIGINS`,
`TELEGRAM_BOT_TOKEN`, `WAZZUP_API_KEY`, `YUBORAMAN_SECRET_TOKEN`,
`DEEPSEEK_API_KEY`, `GEMINI_API_KEY`, VAPID kalitlari.

ATS (telefoniya) va AI kalitlari env'da emas — har bir korxona uchun
Integratsiyalar sahifasidan kiritiladi va bazada saqlanadi.

To'liq ro'yxat — `.env.example`.

## Railway'ga deploy

1. Loyihaga PostgreSQL qo'shing (rasmiy `postgres` shabloni)
2. Shu repodan servis yarating
3. Bazani havola orqali ulang: `DATABASE_URL = ${{Postgres.DATABASE_URL}}`
4. `DATABASE_SSL=false` (ichki tarmoqda SSL kerak emas)
5. **Doimiy xotira (majburiy — bo'lmasa fayllar/backup har deploy'da yo'qoladi):**
   xizmatga bitta Volume qo'shing, uni `/data` yo'liga ulang, so'ng
   `PERSISTENT_DATA_DIR=/data` o'zgaruvchisini belgilang.

`PORT` ni Railway o'zi beradi.

**Sxema va migratsiyalar.** `Procfile` har deploy'da avval
`node scripts/migrate-deploy.js` (= `prisma migrate deploy`), keyin serverni
ishga tushiradi. Faqat hali qo'llanmagan migratsiyalar bajariladi; hech narsa
o'z-o'zidan o'chirilmaydi (`--accept-data-loss` yo'q).

- **Mavjud baza (migratsiya tarixisiz, ilgari `db push` bilan yaratilgan):**
  skript birinchi ishga tushishda `0_init` baseline'ni avtomatik "qo'llangan"
  deb belgilaydi (`prisma migrate resolve --applied 0_init`) va qolgan
  migratsiyalarni qo'llaydi. Ma'lumotga tegilmaydi. Deploy'dan oldin
  Railway Postgres zaxirasini oling. Eski "baza" nusxasidan (sayt formasi,
  kunlik hisobot ustunlari `db push` bilan allaqachon bor) o'tayotganda ham
  shu yo'l: `20261203000000_base_features_merge` migratsiyasi
  `IF NOT EXISTS` bilan yozilgan, mavjud ustunlarga tegmaydi.
- **Bo'sh baza:** barcha migratsiyalar qo'llanib sxema to'liq yaratiladi.
- **Migratsiya xato bersa server ISHGA TUSHMAYDI** — noto'g'ri sxema bilan
  ishlab ma'lumotni buzmaslik uchun. Deploy logida `[Migrate] XATO` qatorini
  ko'ring, tuzating va qayta deploy qiling.

## Xavfsizlik

- Parollar bcrypt (12 rounds) bilan
- Sessiya PostgreSQL'da, cookie `httpOnly` va production'da `secure`
- CSRF himoyasi, helmet, CORS whitelist
- Kirishda captcha, brute-force va rate limit himoyasi
- Ruxsatlar server tomonida tekshiriladi — yopiq bo'limga URL yozib
  ham kirib bo'lmaydi
- ATS va AI kalitlari interfeysga qaytarilmaydi (faqat "to'ldirilgan" belgisi)

Sirlar hech qachon repozitoriyga tushmaydi — `.env` `.gitignore` da.
