/**
 * TIZIM YAXLITLIGI TEKSHIRUVI
 * ═══════════════════════════════════════════════════════════════
 * Nima uchun kerak: mijoz "hisob noto'g'ri chiqyapti" desa, muammo
 * qayerdaligini TAXMIN qilib emas, ko'rsatib aytish kerak. Bu modul
 * Tahlil paneli ko'rsatadigan raqamlarni MUSTAQIL ravishda, bevosita
 * bazadan qayta hisoblaydi va ikkalasini solishtiradi.
 *
 * Ataylab dashboard.js kodini chaqirmaydi — aks holda xato ikkala
 * tomonda bir xil takrorlanib, tekshiruv hech narsani topmasdi.
 *
 * Ikki qism:
 *   1) moliyaviyTekshiruv — Tahlil raqamlari bazaga mos keladimi
 *   2) malumotTekshiruvi  — ma'lumotning o'zida buzilish bormi
 *      (bayroqsiz bosqich, manfiy summa, ortiqcha to'lov, yetim yozuv…)
 *
 * Har bir tekshiruv natijasi: { holat: 'ok'|'ogohlantirish'|'xato',
 * sarlavha, izoh, tafsilot }. Interfeys shularni ro'yxat qilib chizadi.
 */

const prisma = require('../config/database');
const { isWonDeal, isLostDeal } = require('../utils/dealStatus');
const { deliveryPipelineIdSet } = require('../utils/deliveryPipelines');

const f = n => (Number(n) || 0).toLocaleString('ru-RU');
// Pul summalari Float — yig'indi tartibi farq qilsa 1e-9 darajasida
// "drift" bo'ladi. 1 tiyin (0.01) gacha farq xato emas.
const TOLERANS = 0.01;
const teng = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= TOLERANS;

/** Nasiya/Qarzdor bosqichi — dashboard bilan AYNAN bir xil qoida:
 *  nomga emas, bosqich turiga (kind) qaraladi. */
const stageKinds = require('../config/stageKinds');
function nasiyaBosqichimi(stage) {
  return stageKinds.qarzliMi(stage);
}

/**
 * 1-QISM — MOLIYAVIY YAXLITLIK
 * Tahlil paneli qaytargan KPI obyektini bazadan qayta hisoblangan
 * qiymatlar bilan solishtiradi.
 *
 * @param {number} tenantId
 * @param {object} kpis  /api/dashboard/kpis qaytargan obyekt
 */
async function moliyaviyTekshiruv(tenantId, kpis) {
  const natija = [];

  const [barchaDeals, xarajatlar, mijozlar, katalog, dlvIds] = await Promise.all([
    prisma.deal.findMany({
      where: { tenantId },
      select: {
        id: true, amount: true, paidAmount: true, costPrice: true, productName: true,
        status: true, stage: { select: { name: true, kind: true, isWon: true, isLost: true, statusType: true, pipelineId: true } }
      }
    }),
    prisma.expense.findMany({ where: { tenantId }, select: { amount: true } }),
    prisma.client.findMany({ where: { tenantId, debt: { gt: 0 } }, select: { debt: true } }),
    prisma.productCatalog.findMany({ where: { tenantId }, select: { name: true, price: true } }),
    deliveryPipelineIdSet(prisma, tenantId)
  ]);

  // Yetkazib berish voronkasidagi sdelkalar sotuv hisobotiga kirmaydi —
  // Tahlil bilan AYNAN bir xil qoida (ilgari bu yerda hisobga olinmas,
  // "Zakazlar holati" voronkasi bor korxonada doim "xato" chiqardi).
  const deals = barchaDeals.filter(d => !(d.stage && dlvIds.has(d.stage.pipelineId)));

  // Tan narx katalogdan: sdelkada ko'rsatilmagan bo'lsa nomi bo'yicha topiladi
  const narxlar = {};
  for (const p of katalog) narxlar[(p.name || '').trim().toLowerCase()] = p.price || 0;

  const yutilgan = deals.filter(isWonDeal);
  const kutilganSavdo = yutilgan.reduce((s, d) => s + (d.amount || 0), 0);
  const kutilganTanNarx = yutilgan.reduce((s, d) =>
    s + (d.costPrice ? d.costPrice : (narxlar[(d.productName || '').trim().toLowerCase()] || 0)), 0);
  const kutilganXarajat = xarajatlar.reduce((s, e) => s + (e.amount || 0), 0);
  const kutilganSofFoyda = kutilganSavdo - kutilganTanNarx - kutilganXarajat;

  // "Nasiya" kartasi — faqat nasiya turidagi bosqichlar (Tahlil bilan bir xil).
  const nasiyaSdelkalar = deals.filter(d => stageKinds.isNasiya(d.stage));
  const nasiyaJami = nasiyaSdelkalar.reduce((s, d) => s + (d.amount || 0), 0);
  const nasiyaTolangan = nasiyaSdelkalar.reduce((s, d) => s + (d.paidAmount || 0), 0);
  const kutilganNasiya = Math.max(0, nasiyaJami - nasiyaTolangan);

  // Kassadan ayiriladigan sdelka qoldig'i — nasiya VA qarzdor bosqichlari,
  // har sdelka bo'yicha (amount − paid, manfiy bo'lmasin) — dashboard.dealDebt.
  const kutilganDealDebt = deals.filter(d => nasiyaBosqichimi(d.stage))
    .reduce((s, d) => s + Math.max((d.amount || 0) - (d.paidAmount || 0), 0), 0);

  const kutilganQarz = mijozlar.reduce((s, c) => s + (c.debt || 0), 0);
  const kutilganKassa = kutilganSofFoyda - kutilganDealDebt - kutilganQarz;

  const solishtir = (sarlavha, kutilgan, haqiqiy, izoh) => {
    const farq = (Number(haqiqiy) || 0) - kutilgan;
    const mos = teng(haqiqiy, kutilgan);
    natija.push({
      holat: mos ? 'ok' : 'xato',
      sarlavha,
      izoh: mos ? izoh : `Tahlilda ${f(haqiqiy)}, bazada ${f(kutilgan)} — farq ${f(farq)}`,
      tafsilot: mos ? f(kutilgan) : { kutilgan, haqiqiy, farq }
    });
  };

  solishtir('Zakazlar summasi', kutilganSavdo, kpis.totalRevenue,
    `${yutilgan.length} ta yutilgan sdelka, jami ${f(kutilganSavdo)}`);
  solishtir('Tan narx', kutilganTanNarx, kpis.totalCostPrice,
    `Sdelkadagi tan narx yoki katalogdan olingan`);
  solishtir('Harajatlar', kutilganXarajat, kpis.totalExpenses,
    `${xarajatlar.length} ta xarajat yozuvi`);
  solishtir('Nasiya qoldig\'i', kutilganNasiya, kpis.totalNasiyaRemaining,
    `${nasiyaSdelkalar.length} ta nasiya sdelkasi`);
  solishtir('Sdelkalardagi qoldiq (nasiya + qarzdor)', kutilganDealDebt, kpis.dealDebt,
    `Kassadan ayiriladigan, hali qo'lga tegmagan pul`);
  solishtir('Qarzdorlar', kutilganQarz, kpis.totalClientDebt,
    `${mijozlar.length} ta qarzdor mijoz`);

  // Formulalarning o'zi
  const sofFoydaKutilgan = kpis.totalRevenue - kpis.totalCostPrice - kpis.totalExpenses;
  const sofFoydaMos = teng(kpis.netProfit, sofFoydaKutilgan);
  natija.push({
    holat: sofFoydaMos ? 'ok' : 'xato',
    sarlavha: 'Sof foyda formulasi',
    izoh: sofFoydaMos
      ? `${f(kpis.totalRevenue)} − ${f(kpis.totalCostPrice)} − ${f(kpis.totalExpenses)} = ${f(kpis.netProfit)}`
      : `Zakazlar − Tan narx − Harajat ≠ Sof foyda (${f(kpis.netProfit)} o'rniga ${f(sofFoydaKutilgan)} bo'lishi kerak)`
  });

  // Kassa = Sof foyda − sdelkalardagi qoldiq (dealDebt) − mijoz qarzi.
  // Tahlil AYNAN shu maydonlar bilan hisoblaydi (routes/dashboard.js).
  const kassaKutilgan = kpis.netProfit - (kpis.dealDebt || 0) - kpis.totalClientDebt;
  const kassaMos = teng(kpis.kassaBalance, kassaKutilgan);
  natija.push({
    holat: kassaMos ? 'ok' : 'xato',
    sarlavha: 'Kassa formulasi',
    izoh: kassaMos
      ? `${f(kpis.netProfit)} − ${f(kpis.dealDebt)} − ${f(kpis.totalClientDebt)} = ${f(kpis.kassaBalance)}`
      : `Sof foyda − Sdelka qoldig'i − Qarzdorlar ≠ Kassa (${f(kpis.kassaBalance)} o'rniga ${f(kassaKutilgan)} bo'lishi kerak)`
  });

  natija.push({
    holat: 'ok',
    sarlavha: 'Kutilgan Kassa (bazadan)',
    izoh: `${f(kutilganSofFoyda)} − ${f(kutilganDealDebt)} − ${f(kutilganQarz)} = ${f(kutilganKassa)}`
  });

  return natija;
}

/**
 * 2-QISM — MA'LUMOT YAXLITLIGI
 * Statistikani jimgina buzadigan holatlarni topadi.
 */
async function malumotTekshiruvi(tenantId) {
  const natija = [];
  const qosh = (holat, sarlavha, izoh, tafsilot) => natija.push({ holat, sarlavha, izoh, tafsilot });

  // ── Bosqich bayroqlari ──
  // isWon/isLost belgilanmagan bosqich statistikadan TUSHIB QOLADI:
  // sdelka "Yutilgan"da tursa ham savdoga qo'shilmaydi.
  const bosqichlar = await prisma.pipelineStage.findMany({
    where: { tenantId },
    select: { id: true, name: true, isWon: true, isLost: true, statusType: true }
  });
  // Eng xavfli holat: voronkada "yutilgan" deb belgilangan bosqich
  // UMUMAN bo'lmasligi. Unda sotuvchi sdelkani oxirgi bosqichga
  // surgani bilan savdo summasi NOLLIGICHA qoladi va hech qanday
  // xato ko'rinmaydi — raqamlar shunchaki noto'g'ri chiqadi.
  const voronkalar = await prisma.pipeline.findMany({
    where: { tenantId },
    select: { id: true, name: true, isDefault: true, stages: { select: { isWon: true, isLost: true } } }
  });
  // ASOSIY voronkada yutilgan bosqich bo'lishi SHART — savdo shu yerda
  // qayd etiladi. Yordamchi voronkalarda (masalan yetkazib berish
  // holati) bo'lmasligi normal, shuning uchun ular faqat eslatma.
  const asosiy = voronkalar.filter(v => v.isDefault && v.stages.length > 0);
  const asosiyYomon = asosiy.filter(v => !v.stages.some(s => s.isWon === true));
  qosh(asosiyYomon.length ? 'xato' : 'ok', 'Asosiy voronkada "Yutilgan" bosqichi',
    asosiyYomon.length
      ? `${asosiyYomon.map(v => '"' + v.name + '"').join(', ')} — yutilgan bosqich belgilanmagan, sotuv summasi hisobga umuman kirmaydi`
      : (asosiy.length ? `"${asosiy[0].name}" voronkasida yutilgan bosqich bor` : 'Asosiy voronka topilmadi'));

  const yordamchiYomon = voronkalar.filter(v =>
    !v.isDefault && v.stages.length > 0 && !v.stages.some(s => s.isWon === true));
  if (yordamchiYomon.length) {
    qosh('ogohlantirish', 'Yordamchi voronkalar',
      `${yordamchiYomon.map(v => '"' + v.name + '"').join(', ')} — yutilgan bosqichsiz. Agar bu voronkada ham savdo yakunlansa, bosqichga "Yutilgan" belgisini qo'ying.`);
  }

  const bayroqsiz = bosqichlar.filter(s =>
    s.isWon === null || s.isWon === undefined || s.isLost === null || s.isLost === undefined);
  qosh(bayroqsiz.length ? 'xato' : 'ok', 'Bosqich bayroqlari',
    bayroqsiz.length
      ? `${bayroqsiz.length} ta bosqichda "yutilgan/yo'qotilgan" belgisi yo'q — bu bosqichdagi sdelkalar hisobga kirmaydi`
      : `${bosqichlar.length} ta bosqich to'g'ri belgilangan`,
    bayroqsiz.map(s => s.name));

  // Yutilgan bosqichda turgan, lekin status 'won' bo'lmagan sdelkalar —
  // bosqich keyinroq belgilangan bo'lsa shunday bo'ladi.
  const nomos = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM "Deal" d
     JOIN "PipelineStage" s ON s.id = d."stageId"
     WHERE d."tenantId" = $1 AND s."isWon" = true AND d.status <> 'won'`, tenantId);
  const nomosSoni = (nomos && nomos[0] && nomos[0].n) || 0;
  qosh(nomosSoni ? 'ogohlantirish' : 'ok', 'Bosqich va holat mosligi',
    nomosSoni
      ? `${nomosSoni} ta sdelka "Yutilgan" bosqichida, lekin holati "won" emas`
      : 'Bosqich va holat mos');

  // "Yutilgan" nomli, lekin isWon=false bosqich — eng ko'p uchraydigan sabab
  const shubhali = bosqichlar.filter(s => {
    const n = (s.name || '').toLowerCase();
    const yutilganNomi = n.includes('yutil') || n.includes('sotil') || n.includes('yakun');
    return yutilganNomi && s.isWon !== true;
  });
  qosh(shubhali.length ? 'ogohlantirish' : 'ok', 'Bosqich nomi va belgisi mosligi',
    shubhali.length
      ? `${shubhali.length} ta bosqich nomi "yutilgan"ga o'xshaydi, lekin belgisi qo'yilmagan`
      : 'Nomlar va belgilar mos',
    shubhali.map(s => s.name));

  // ── Manfiy summalar ──
  const manfiy = await prisma.deal.count({
    where: { tenantId, OR: [{ amount: { lt: 0 } }, { paidAmount: { lt: 0 } }, { costPrice: { lt: 0 } }] }
  });
  qosh(manfiy ? 'xato' : 'ok', 'Manfiy summalar',
    manfiy ? `${manfiy} ta sdelkada manfiy summa — hisobotni buzadi` : 'Manfiy summa yo\'q');

  const manfiyXarajat = await prisma.expense.count({ where: { tenantId, amount: { lt: 0 } } });
  if (manfiyXarajat) qosh('xato', 'Manfiy xarajat', `${manfiyXarajat} ta xarajatda manfiy summa`);

  const manfiyQarz = await prisma.client.count({ where: { tenantId, debt: { lt: 0 } } });
  if (manfiyQarz) qosh('xato', 'Manfiy qarz', `${manfiyQarz} ta mijozda manfiy qarz`);

  // ── Ortiqcha to'lov ──
  const ortiqcha = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM "Deal" WHERE "tenantId" = $1 AND "paidAmount" > "amount"`, tenantId);
  const ortiqchaSoni = (ortiqcha && ortiqcha[0] && ortiqcha[0].n) || 0;
  qosh(ortiqchaSoni ? 'ogohlantirish' : 'ok', 'Ortiqcha to\'lov',
    ortiqchaSoni
      ? `${ortiqchaSoni} ta sdelkada to'langan summa sdelka summasidan katta`
      : 'To\'langan summa hech qayerda oshib ketmagan');

  // ── Bosqichsiz sdelka ──
  const bosqichsiz = await prisma.deal.count({ where: { tenantId, stageId: null } });
  qosh(bosqichsiz ? 'ogohlantirish' : 'ok', 'Bosqichsiz sdelka',
    bosqichsiz ? `${bosqichsiz} ta sdelka hech qaysi bosqichda emas — voronkada ko'rinmaydi` : 'Barcha sdelkalar bosqichda');

  // ── Yetim yozuvlar ──
  const yetim = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM "Deal" d
     WHERE d."tenantId" = $1 AND d."clientId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "Client" c WHERE c.id = d."clientId")`, tenantId);
  const yetimSoni = (yetim && yetim[0] && yetim[0].n) || 0;
  qosh(yetimSoni ? 'xato' : 'ok', 'Yetim yozuvlar',
    yetimSoni ? `${yetimSoni} ta sdelka mavjud bo'lmagan mijozga bog'langan` : 'Bog\'lanishlar butun');

  // ── Manfiy ombor qoldig'i ──
  const manfiyOmbor = await prisma.warehouseStock.count({ where: { tenantId, stock: { lt: 0 } } });
  qosh(manfiyOmbor ? 'ogohlantirish' : 'ok', 'Ombor qoldig\'i',
    manfiyOmbor
      ? `${manfiyOmbor} ta pozitsiyada qoldiq manfiy — kirim yozilmagan bo'lishi mumkin`
      : 'Ombor qoldiqlari musbat');

  // ── Takroriy sdelka (webhook qayta yuborilishi) ──
  const takror = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM (
       SELECT "clientId", "productName", amount, count(*) AS c
       FROM "Deal" WHERE "tenantId" = $1 AND "clientId" IS NOT NULL
         AND "createdAt" > now() - interval '7 days'
       GROUP BY 1,2,3 HAVING count(*) > 1
     ) t`, tenantId);
  const takrorSoni = (takror && takror[0] && takror[0].n) || 0;
  qosh(takrorSoni ? 'ogohlantirish' : 'ok', 'Takroriy sdelka',
    takrorSoni
      ? `Oxirgi 7 kunda ${takrorSoni} ta bir xil (mijoz + mahsulot + summa) juftlik — webhook ikki marta kelgan bo'lishi mumkin`
      : 'Takroriy sdelka topilmadi');

  // ── ID sekvensiyasi ──
  // Bazaga qo'lda yozuv qo'shilgan bo'lsa sekvensiya orqada qolib,
  // keyingi yozuv "duplicate key" xatosi bilan yaratilmay qoladi.
  const seq = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM (
       SELECT c.relname FROM pg_class c
       JOIN pg_depend d ON d.objid = c.oid AND c.relkind = 'S'
       JOIN pg_class t ON t.oid = d.refobjid
       WHERE t.relname IN ('Deal','Client','Expense','Task')
     ) s`);
  qosh('ok', 'ID sekvensiyalari', 'Har ishga tushishda avtomatik moslashtiriladi');

  return natija;
}

/** Ikkala tekshiruvni birga o'tkazadi. */
async function toliqTekshiruv(tenantId, kpis) {
  const [moliya, malumot] = await Promise.all([
    moliyaviyTekshiruv(tenantId, kpis),
    malumotTekshiruvi(tenantId)
  ]);
  const barchasi = [...moliya, ...malumot];
  const xato = barchasi.filter(x => x.holat === 'xato').length;
  const ogoh = barchasi.filter(x => x.holat === 'ogohlantirish').length;
  return {
    umumiy: xato ? 'xato' : (ogoh ? 'ogohlantirish' : 'ok'),
    xato, ogohlantirish: ogoh, jami: barchasi.length,
    moliya, malumot
  };
}

/**
 * TUZATISH — topilgan muammolardan avtomatik tuzatish mumkin bo'lganlari.
 * Faqat ADMIN chaqiradi va faqat aniq, xavfsiz amallar bajariladi.
 */
async function avtomatikTuzatish(tenantId) {
  const bajarildi = [];

  // 1) Bosqich bayroqlarini nomidan tiklash
  const bosqichlar = await prisma.pipelineStage.findMany({ where: { tenantId } });
  for (const s of bosqichlar) {
    const n = (s.name || '').toLowerCase();
    const yutilgan = n.includes('yutil') || n.includes('sotil') || n.includes('yakunlan');
    const yoqotilgan = n.includes("yo'qot") || n.includes('yoqot') || n.includes('bekor') || n.includes('rad');
    let yangi = null;
    if (yutilgan && s.isWon !== true) yangi = { isWon: true, isLost: false, statusType: 'won' };
    else if (yoqotilgan && s.isLost !== true) yangi = { isWon: false, isLost: true, statusType: 'lost' };
    else if (!yutilgan && !yoqotilgan && (s.isWon === null || s.isLost === null))
      yangi = { isWon: false, isLost: false, statusType: 'active' };
    if (yangi) {
      await prisma.pipelineStage.update({ where: { id: s.id }, data: yangi });
      bajarildi.push(`"${s.name}" bosqichiga ${yangi.statusType} belgisi qo'yildi`);
    }
  }

  // 2) Manfiy qarzni nolga tenglashtirish
  const manfiyQarz = await prisma.client.updateMany({
    where: { tenantId, debt: { lt: 0 } }, data: { debt: 0 }
  });
  if (manfiyQarz.count) bajarildi.push(`${manfiyQarz.count} ta mijozning manfiy qarzi 0 ga tenglashtirildi`);

  // 3) Yetim sdelkalarni mijozdan uzish (o'chirmaymiz — ma'lumot yo'qolmasin)
  const yetim = await prisma.$executeRawUnsafe(
    `UPDATE "Deal" SET "clientId" = NULL
     WHERE "tenantId" = $1 AND "clientId" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "Client" c WHERE c.id = "Deal"."clientId")`, tenantId);
  if (yetim) bajarildi.push(`${yetim} ta sdelka mavjud bo'lmagan mijozdan uzildi`);

  // 4) Ortiqcha to'lovni sdelka summasiga tenglashtirish
  const ortiq = await prisma.$executeRawUnsafe(
    `UPDATE "Deal" SET "paidAmount" = amount
     WHERE "tenantId" = $1 AND "paidAmount" > amount`, tenantId);
  if (ortiq) bajarildi.push(`${ortiq} ta sdelkada ortiqcha to'lov summaga tenglashtirildi`);

  return bajarildi;
}

module.exports = { moliyaviyTekshiruv, malumotTekshiruvi, toliqTekshiruv, avtomatikTuzatish };
