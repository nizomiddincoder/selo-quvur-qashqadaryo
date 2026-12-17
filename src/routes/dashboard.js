const express = require('express')
const prisma = require('../config/database')
const stageKinds = require('../config/stageKinds')
const edition = require('../config/edition')
const { protect, hasPermission, hasSectionAccess } = require('../middleware/auth')
const { dealOwnershipWhere, canViewAllDeals } = require('../utils/dealAccess')
const { sendServerError } = require('../utils/response');
const { getDateRange, monthKey, dayKey } = require('../utils/dateRange');
const { isWonDeal, isLostDeal, wonDealWhere } = require('../utils/dealStatus');
const { resolveDeliveryPipelines } = require('../utils/deliveryPipelines');
const kpiConfig = require('../config/kpiConfig');
const currency = require('../services/currency');

// ═══ VALYUTA ═══════════════════════════════════════════════════════
// Har sdelka o'z valyutasida saqlanadi (so'm/$/€). Hisobot endpointlari
// ma'lumotni olgach BIR MARTA asosiy valyutaga o'tkazadi (o'z sanasidagi
// Markaziy bank kursi bilan) — quyidagi formulalar o'zgarishsiz qoladi.
// Shu sababli pul summasi tanlanadigan har so'rovda `currency` va
// `createdAt` ham tanlanishi SHART. Modul yo'q tarifda — o'zgarishsiz.
const fxOf = (req) => currency.context(req.user.tenantId);

const router = express.Router()

// Protect routes - require authentication
router.use(protect)

const isPostgres = process.env.DATABASE_URL && (process.env.DATABASE_URL.startsWith('postgres://') || process.env.DATABASE_URL.startsWith('postgresql://'));
const mode = isPostgres ? 'insensitive' : undefined;

// Helper for dates — the actual filter-string parsing now lives in
// utils/dateRange.js, shared with src/routes/export.js so the two can't
// drift out of sync (they used to: export.js had its own thinner copy that
// silently treated "Kecha"/"Shu hafta"/"O'tgan oy" as "all time").
function buildWhere(filter, req) {
  const tenantScope = req && req.user ? { tenantId: req.user.tenantId } : {};
  const range = getDateRange(filter, req ? req.query : {});
  if (!range) return tenantScope;
  return { ...tenantScope, createdAt: range };
}

/**
 * "LEAD HOLATI" PANELI UCHUN BOSQICHLAR KESIMI
 * ═══════════════════════════════════════════════════════════════
 * Panelning qatorlari korxonaning HAQIQIY voronka bosqichlaridan
 * quriladi. Ilgari ular front-end'da qattiq yozilgan edi
 * ("Jarayonda / Kutilmoqda / 99% Zakaz / Zakazlar / Otkaz") va soni
 * bosqich NOMIDAN kalit so'z qidirib topilardi
 * (stage.name.includes('99')). Buning ikki oqibati bor edi:
 *
 *   1) Tizimning standart bosqichlari orasida "99%" degan bosqich
 *      umuman yo'q (src/config/stageKinds.js) — o'sha qator hech
 *      qachon to'lmasdi, doim "0 ta" bo'lib turaverardi.
 *   2) Mijoz bosqich qo'shsa, o'chirsa yoki qayta nomlasa panel
 *      eski nomlar bilan qolib ketardi — ya'ni panel Sdelkalar
 *      bo'limidagi voronkani aks ettirmasdi.
 *
 * Bosqichlar ro'yxati BAZADAN olinadi, sdelkalardan emas — shuning
 * uchun hali bironta sdelka tushmagan bosqich ham panelda "0 ta"
 * bo'lib turadi va voronka to'liq ko'rinadi.
 *
 * Sanoq esa AYNAN totalLeads hisoblangan to'plamdan olinadi, shuning
 * uchun qatorlar yig'indisi doim "Jami Lead"ga teng chiqadi.
 *
 * Yetkazib berish ("zakaz") voronkalari chiqarib tashlanadi —
 * sotuv hisoboti bo'ylab hamma joyda shunday (qarang: salesDeals).
 */
async function buildLeadStatus(prisma, tenantId, periodDeals, total, dlvPipelineIds) {
  const stageWhere = { tenantId };
  if (dlvPipelineIds && dlvPipelineIds.size) {
    const dlvIds = [...dlvPipelineIds];
    // pipelineId = null bo'lgan eski bosqichlar ham qolsin: ular hech
    // qanday voronkaga tegishli emas, demak yetkazib berish voronkasi
    // ham emas. `notIn` NULL qatorlarni o'zi tashlab yuboradi.
    stageWhere.OR = [{ pipelineId: null }, { pipelineId: { notIn: dlvIds } }];
  }

  const stages = await prisma.pipelineStage.findMany({
    where: stageWhere,
    select: {
      id: true, name: true, kind: true, color: true, order: true,
      isWon: true, isLost: true, pipelineId: true,
      pipeline: { select: { name: true } }
    },
    orderBy: [{ pipelineId: 'asc' }, { order: 'asc' }, { id: 'asc' }]
  }).catch(() => []);

  // Sdelkalarni BITTA o'tishda bosqich bo'yicha yig'amiz — bosqich
  // soni cheklanmagan (mijoz xohlagancha qo'shadi), har biriga alohida
  // COUNT so'rovi yuborish panelni sekinlashtirardi.
  const tally = new Map();
  let otherCount = 0;
  let otherAmount = 0;
  for (const d of periodDeals) {
    const sid = d.stageId || null;
    if (!sid) { otherCount += 1; otherAmount += d.amount || 0; continue; }
    const cur = tally.get(sid) || { count: 0, amount: 0 };
    cur.count += 1;
    cur.amount += d.amount || 0;
    tally.set(sid, cur);
  }

  const rows = stages.map(st => {
    const t = tally.get(st.id) || { count: 0, amount: 0 };
    tally.delete(st.id);
    return {
      id: st.id,
      name: st.name,
      kind: st.kind || null,
      color: st.color || '#94A3B8',
      pipelineId: st.pipelineId,
      pipelineName: st.pipeline ? st.pipeline.name : null,
      isWon: !!st.isWon,
      isLost: !!st.isLost,
      count: t.count,
      amount: t.amount
    };
  });

  // Bosqichi biriktirilmagan (yoki ro'yxatga tushmagan) sdelkalar ham
  // ko'rinsin — aks holda qatorlar yig'indisi "Jami Lead"dan kam
  // chiqib, raqam yo'qolgandek tuyulardi.
  for (const t of tally.values()) { otherCount += t.count; otherAmount += t.amount; }
  if (otherCount > 0) {
    rows.push({
      id: null,
      name: 'Bosqich biriktirilmagan',
      kind: null,
      color: '#94A3B8',
      pipelineId: null,
      pipelineName: null,
      isWon: false,
      isLost: false,
      count: otherCount,
      amount: otherAmount
    });
  }

  // Bir nechta sotuv voronkasi bo'lsa, front-end qatorlarda voronka
  // nomini ham ko'rsatadi — bir xil nomli bosqichlar chalkashmasin.
  const pipelineIds = new Set(stages.map(s => s.pipelineId).filter(v => v != null));

  return { total, multiPipeline: pipelineIds.size > 1, stages: rows };
}

// KPI metrics
router.get('/kpis', async (req, res, next) => {
  try {
    // Rahbar (yoki "barcha sdelkalar" ruxsati) — butun kompaniya; xodim — faqat o'zi.
    // Ilgari faqat sdelkalar ro'yxati cheklanardi: ochiq sdelkalar, vazifalar va
    // oylik daromad xodimga butun kompaniya bo'yicha chiqardi.
    const isAdmin = canViewAllDeals(req.user);
    const where = buildWhere(req.query.filter, req);
    if (!isAdmin) {
      where.managerId = req.userId;
    }
    const mine = isAdmin ? {} : { managerId: req.userId };
    
    const fx = await fxOf(req);
    const deals = fx.normalizeDeals(await prisma.deal.findMany({
      where,
      select: {
        id: true,
        title: true,
        productName: true,
        amount: true,
        paidAmount: true,
        costPrice: true,
        quantity: true,
        deliveryPrice: true,
        currency: true,
        status: true,
        source: true,
        createdAt: true,
        updatedAt: true,
        managerId: true,
        stageId: true,
        stage: { select: { id: true, name: true, kind: true, pipelineId: true, isWon: true, isLost: true, statusType: true } },
        // Eslatma: Client modelida "address" maydoni yo'q — mavjudi
        // "companyAddress". Ilgari "address" so'ralib, Prisma uni har
        // safar avtomatik olib tashlab, ogohlantirish yozib turardi.
        client: { select: { id: true, name: true, phone: true, city: true, companyAddress: true } },
        manager: { select: { id: true, fullName: true, name: true } }
      }
    }));

    // Calculate real-time counts from DB
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0,0,0,0);

    const dateRangeWhere = where.createdAt ? { createdAt: where.createdAt, tenantId: req.user.tenantId } : { tenantId: req.user.tenantId };
    if (!isAdmin) {
      dateRangeWhere.ownerId = req.userId;
    }

    // Mijozlar — Client jadvali (Contact/Company eski, ulardan foydalanilmaydi)
    const [totalContacts, noPhoneContacts, totalCompanies, openDealsCount, wonDealsThisMonth, pendingTasksCount] = await Promise.all([
      prisma.client.count({
        where: dateRangeWhere
      }),
      prisma.client.count({
        where: {
          ...dateRangeWhere,
          OR: [
            { phone: null },
            { phone: "" },
            { phone: "undefined" },
            { phone: "noma'lum" }
          ]
        }
      }),
      Promise.resolve(0),
      prisma.deal.count({ where: { status: { in: ['open', 'new'] }, tenantId: req.user.tenantId, ...mine } }),
      // Shu oyda SOTILGAN (yopilgan) sdelkalar — closedAt bo'yicha; closedAt
      // bo'lmagan eski yozuvlar uchun yaratilgan sana. Ilgari faqat createdAt
      // edi: o'tgan oy kelgan lid shu oy sotilsa, shu oy daromadiga tushmasdi.
      prisma.deal.findMany({
        where: {
          tenantId: req.user.tenantId,
          ...mine,
          AND: [wonDealWhere(), { OR: [{ closedAt: { gte: startOfMonth } }, { closedAt: null, createdAt: { gte: startOfMonth } }] }]
        },
        select: { amount: true, currency: true, createdAt: true }
      }).then(rows => fx.normalizeDeals(rows)),
      prisma.task.count({ where: { completed: false, tenantId: req.user.tenantId, ...(isAdmin ? {} : { assignedToId: req.userId }) } })
    ]);

    const monthlyRevenue = wonDealsThisMonth.reduce((sum, d) => sum + (d.amount || 0), 0);

    // Xarajat davri FAQAT `date` (xarajat sanasi) bo'yicha — Excel eksport va
    // Oy yopish bilan bir xil. Ilgari `createdAt OR date` edi: 30-sentabr
    // xarajati 2-oktabrda kiritilsa ikkala oyda ham ko'rinardi.
    const expenseWhere = where.createdAt ? { date: where.createdAt, tenantId: req.user.tenantId } : { tenantId: req.user.tenantId };
    const expenses = fx.normalizeExpenses(await prisma.expense.findMany({ where: expenseWhere }));

    // isWonDeal / isDealCanceled endi utils/dealStatus.js dan keladi —
    // Mahsulotlar katalogi, AI va boshqa bo'limlar ham xuddi shu ta'rifni
    // ishlatadi, shuning uchun summalar sahifalar orasida mos keladi.
    const getEffectivePaid = (d) => {
      return isWonDeal(d) ? (d.amount || 0) : 0;
    };

    const isDealCanceled = isLostDeal;

    // MUHIM: "zakaz" nomli voronka(lar) — masalan "Zakazlar Holati" — sotuv
    // hisobotidan (won/totalRevenue) ALOHIDA, chunki bu yetkazib berish
    // holatini kuzatish uchun (o'z totalOrders ko'rsatkichi bor), asosiy
    // sotuv voronkasi (masalan "Asosiy voronka") bilan bir xil sdelkani
    // ikki marta hisoblab yubormasligi kerak. findFirst bitta pipeline
    // qaytarardi, lekin bir nechta shu nomli voronka bo'lsa (haqiqiy
    // hodisa — bu tenant'da xuddi shunday topildi), boshqalari e'tiborsiz
    // qolib, "Jami sotilgan" raqami sahifalar orasida mos kelmay qolardi.
    const dlvPipelines = await resolveDeliveryPipelines(prisma, req.user.tenantId);
    const dlvPipelineIds = new Set(dlvPipelines.map(p => p.id));
    const dlvPipelineId = dlvPipelineIds.size ? [...dlvPipelineIds][0] : null;
    const dlvDeals = deals.filter(d => dlvPipelineIds.has(d.stage?.pipelineId));

    // `deals` allaqachon davr bo'yicha filtrlangan (buildWhere →
    // utils/dateRange.js) — demak bu ro'yxatning o'zi "davrda yaratilgan"
    // sdelkalar. Ilgari shu yerda filtrning IKKINCHI, to'liqsiz nusxasi bor
    // edi ('week' va 'last-month' holatlari yo'q) — "Shu hafta" / "O'tgan oy"
    // tanlanganda lead, voronka, manba ko'rsatkichlari 0 chiqardi.
    const dealsCreatedInPeriod = deals;

    const totalOrders = dlvDeals.length;
    // Sotuv voronkasi hisobotlari (won/revenue/tan narx) uchun "zakaz"
    // voronkasidagi sdelkalarni chiqarib tashlaymiz — aks holda bitta
    // sdelka ham sotuv hisobotida, ham yetkazib berish hisobotida alohida
    // hisoblanib, "Jami sotilgan" raqami sahifalar orasida mos kelmaydi.
    const salesDeals = dlvPipelineIds.size ? deals.filter(d => !dlvPipelineIds.has(d.stage?.pipelineId)) : deals;
    const salesDealsCreatedInPeriod = dlvPipelineIds.size ? dealsCreatedInPeriod.filter(d => !dlvPipelineIds.has(d.stage?.pipelineId)) : dealsCreatedInPeriod;
    const totalLeads = dlvPipelineIds.size
      ? dealsCreatedInPeriod.filter(d => !dlvPipelineIds.has(d.stage?.pipelineId)).length
      : dealsCreatedInPeriod.length;

    // ── Source Breakdown (target, instagram, telegram, phone, office) ──
    const getSourceNorm = d => String(d.source || d.client?.source || '').trim().toLowerCase();
    const isTargetSource    = d => { const s = getSourceNorm(d); return s === 'target' || s.includes('meta') || s.includes('facebook') || s.includes('target'); };
    const isInstagramSource = d => { const s = getSourceNorm(d); return s === 'instagram' || s.includes('insta') || s.includes('direct'); };
    const isTelegramSource  = d => { const s = getSourceNorm(d); return s === 'telegram' || s.includes('tg') || s.includes('bot'); };
    const isPhoneSource     = d => { const s = getSourceNorm(d); return s === 'phone' || s === 'telefon' || s.includes('aloqa') || s.includes('qo\'ng\'iroq') || s.includes('call'); };
    const isOfficeSource    = d => { const s = getSourceNorm(d); return s === 'office' || s === 'ofis' || s.includes('do\'kon') || s.includes('dokon') || s.includes('shourum'); };
    // Sayt orqali: sayt formasi integratsiyasi ('sayt') yoki qo'lda tanlangan
    const isSiteSource      = d => { const s = getSourceNorm(d); return s === 'sayt' || s === 'website' || s.includes('sayt') || s.includes('veb'); };

    const buildChannelStats = (filterFn) => {
      const channelDeals = dealsCreatedInPeriod.filter(filterFn);
      const leads = channelDeals.length;
      const wonDeals = channelDeals.filter(isWonDeal);
      const wonCount = wonDeals.length;
      const wonAmount = wonDeals.reduce((s, d) => s + getEffectivePaid(d), 0);
      const winRate = leads > 0 ? Math.round((wonCount / leads) * 100) : 0;
      return { leads, wonCount, wonAmount, winRate };
    };

    const sourceBreakdown = {
      target:    buildChannelStats(isTargetSource),
      instagram: buildChannelStats(isInstagramSource),
      telegram:  buildChannelStats(isTelegramSource),
      phone:     buildChannelStats(isPhoneSource),
      office:    buildChannelStats(isOfficeSource),
      sayt:      buildChannelStats(isSiteSource),
      // Yuqoridagi kanallarning hech biriga tushmagan leadlar (oddiy, import,
      // tavsiya, qo'lda yozilgan boshqa manbalar) — ular ham yo'qolib qolmasin
      boshqa:    buildChannelStats(d => !isTargetSource(d) && !isInstagramSource(d) && !isTelegramSource(d) && !isPhoneSource(d) && !isOfficeSource(d) && !isSiteSource(d))
    };

    const sourcesCount = {
      target: sourceBreakdown.target.leads,
      instagram: sourceBreakdown.instagram.leads,
      telegram: sourceBreakdown.telegram.leads,
      phone: sourceBreakdown.phone.leads,
      office: sourceBreakdown.office.leads,
      sayt: sourceBreakdown.sayt.leads,
      boshqa: sourceBreakdown.boshqa.leads
    };

    // Instagram uchun qo'shimcha ko'rsatkich: "nechta ODAM yozdi" — bu
    // yuqoridagi "lead" bilan bir xil narsa emas. Lead — shu davrda
    // YARATILGAN yangi sdelka; bu yerdagi son esa shu davrda Instagram'dan
    // kelgan xabarlarni yuborgan NOYOB odamlar soni (eski mijoz qayta
    // yozsa ham hisoblanadi). Instagram umuman ulanmagan bo'lsa (hech
    // qachon xabar kelmagan) — maydon butunlay qo'yilmaydi, frontend
    // shu holatda o'sha qatorni yashiradi.
    // Tarifda Instagram moduli bo'lmasa (masalan, yuqori tarifdan tushirilgan
    // kompaniyada eski xabarlar qolgan bo'lsa ham) bu ko'rsatkich chiqmaydi.
    if (edition.hasModule('instagram')) try {
      const igMsgWhere = { tenantId: req.user.tenantId, isOutgoing: false };
      if (where.createdAt) igMsgWhere.timestamp = where.createdAt;
      const igHasAny = await prisma.instagramMessage.count({ where: { tenantId: req.user.tenantId } });
      if (igHasAny > 0) {
        const igSenders = await prisma.instagramMessage.findMany({ where: igMsgWhere, select: { senderId: true } });
        sourceBreakdown.instagram.uniqueSenders = new Set(igSenders.map(m => m.senderId)).size;
      }
    } catch (e) { /* Instagram jadvali/ulanishi bo'lmasa — jim o'tkazib yuboramiz */ }

    let calculatedRevenue = salesDeals.reduce((sum, d) => sum + getEffectivePaid(d), 0);
    let totalRevenue = calculatedRevenue;

    // Nasiya va Qarzdor bosqichlaridagi to'lanmagan qoldiq.
    // MUHIM: bosqich NOMIGA emas, TURIGA (kind) qaraladi — mijoz
    // bosqichni qayta nomlasa qarzdorlik yo'qolib qolmasin uchun.
    const nasiyaDeals = salesDeals.filter(d => stageKinds.qarzliMi(d.stage));
    const nasiyaDebt = nasiyaDeals.reduce((sum, d) => sum + Math.max((d.amount || 0) - (d.paidAmount || 0), 0), 0);
    const totalDebt = nasiyaDebt;
    const dealDebt = nasiyaDebt;

    const wonDeals = salesDeals.filter(isWonDeal);
    let won = wonDeals.length;
    let lost = salesDeals.filter(isDealCanceled).length;

    // "Lead Holati" paneli uchun "Kutilmoqda" — umumiy (jami - won - lost)
    // emas, balki operator hali "Qayta aloqa" vazifasini bajarmagan, ya'ni
    // haqiqatan ham kutilayotgan sdelkalar soni (Sdelkalar bo'limidagi
    // "Qayta aloqa" tushunchasi bilan bir xil).
    const pendingCallbacks = await prisma.task.count({
      where: { tenantId: req.user.tenantId, actionType: 'Qayta aloqa', completed: false, dealId: { not: null } }
    }).catch(() => 0);

    let totalExpenses = 0, totalCostPrice = 0, totalClientDebt = 0;
    let manualDebt = 0;
    let totalMarketingExpenses = 0;
    let expenseByCategory = {};

    if (isAdmin) {
      totalExpenses = expenses.reduce((sum, e) => sum + (e.amount || 0), 0);
      // Xarajat kategoriyasi turli joylarda turlicha yozilishi mumkin
      // (masalan sdelka ichidagi "Transport Xarajati" tugmasi katta harf
      // bilan 'Transport' yozadi, boshqa joylar kichik harf bilan
      // 'transport') — normallashtirilmasa, bir xil kategoriya "Xarajatlar
      // tarkibi" grafigida ikkita alohida qator bo'lib ko'rinardi.
      const normalizeCategory = (raw) => {
        const c = String(raw || 'boshqa').trim().toLowerCase();
        if (c === 'salary') return 'maosh';
        if (c === 'office') return 'ofis';
        if (c === 'other') return 'boshqa';
        return c;
      };
      for (const exp of expenses) {
        const cat = normalizeCategory(exp.category);
        expenseByCategory[cat] = (expenseByCategory[cat] || 0) + (exp.amount || 0);
        if (cat === 'marketing' || cat === 'reklama') {
          totalMarketingExpenses += (exp.amount || 0);
        }
      }
      // Ba'zi sdelkalarda costPrice hali qo'lda/avtomatik o'rnatilmagan
      // bo'lishi mumkin (masalan eski yozuvlar) — bunday holda Mahsulotlar
      // katalogidagi shu nomdagi mahsulot narxi zaxira sifatida ishlatiladi,
      // xuddi productCatalog.js dagi "Tan narx" hisobi kabi — ikkala sahifa
      // doim bir xil summani ko'rsatishi uchun.
      let catalogPriceByName = {};
      try {
        const catalogEntries = await prisma.productCatalog.findMany({ where: { tenantId: req.user.tenantId }, select: { name: true, price: true } });
        for (const c of catalogEntries) catalogPriceByName[(c.name || '').trim().toLowerCase()] = c.price || 0;
      } catch (e) {}
      // deal.costPrice — SDELKA bo'yicha jami tan narx (katalog narxi × miqdor,
      // deals.js'da shunday yoziladi). Zaxira (katalogdan) ham miqdorga ko'paytiriladi (F-10).
      totalCostPrice = wonDeals.reduce((sum, d) => {
        if (d.costPrice) return sum + d.costPrice;
        const fallback = catalogPriceByName[(d.productName || '').trim().toLowerCase()] || 0;
        const qty = d.quantity && d.quantity > 0 ? d.quantity : parseProduct(d.productName).qty;
        return sum + (fallback ? fx.fromSom(fallback * qty, d.createdAt) : 0);   // katalog narxi so'mda
      }, 0);

      // ESLATMA: sdelka ichidagi "Transport Xarajati" tugmasi
      // (POST /api/deals/:id/expenses, src/routes/deals.js) allaqachon
      // haqiqiy Expense yozuvi yaratadi (category: 'Transport') VA
      // deal.deliveryPrice'ni ham to'ldiradi — shu deliveryPrice'ni bu
      // yerda yana totalExpenses'ga qo'shish uni IKKI MARTA hisoblardi
      // (bir marta Expense orqali, yana bir marta deliveryPrice orqali).
      // Shu sabab deliveryPrice bu yig'indiga qo'shilmaydi — real xarajat
      // allaqachon yuqoridagi `expenses` ro'yxati orqali hisoblangan.

      try {
        const clientDebtAgg = await prisma.client.aggregate({
          _sum: { debt: true },
          where: { debt: { gt: 0 }, tenantId: req.user.tenantId }
        });
        manualDebt = fx.fromSom(clientDebtAgg._sum.debt || 0);   // mijoz qarzi so'mda kiritiladi
      } catch(e) {}

      totalClientDebt = manualDebt;
    }

    // Sof foyda = Zakazlar (tushum) − Tan narx − Xarajatlar. Oylik/KPI
    // (totalSalaries) shu zanjirga kirmaydi — u alohida "Oylik & KPI"
    // bo'limida kuzatiladi va Sof foyda/Kassaga ta'sir qilmaydi.
    const netProfit = totalRevenue - totalCostPrice - totalExpenses;

    // ── Salary & Fines ──
    // MUHIM: xodimlar oyligi ilgari "Sof foyda"ga UMUMAN kirmasdi — u
    // faqat "Oylik & KPI" bo'limida alohida ko'rinardi, Xarajatlar
    // jadvaliga esa hech qachon yozilmasdi. Natijada Tahlil bo'limidagi
    // sof foyda haqiqiy foydadan oylik summasi qadar yuqori chiqardi.
    // Endi oylik ham xarajat sifatida hisobga olinadi.
    const currentMonth = monthKey(new Date());   // mahalliy oy (Oy yopish bilan bir xil)
    let allSalaries = [], allFines = [];
    // KPI stavkasi (har yutilgan sdelka uchun) — Sozlamalar → Oylik/KPI.
    // Ilgari bu yerda 120 000 qattiq yozilgan edi va admin sozlamasi faqat
    // Oy yopishda hisobga olinardi — jonli KPI bilan Tarix mos kelmasdi.
    let kpiCfg = kpiConfig.standart();
    try {
      const [salaries, fines, settingsRow] = await Promise.all([
        prisma.managerSalary.findMany({ where: { tenantId: req.user.tenantId } }),
        prisma.managerFine.findMany({ where: { month: currentMonth, tenantId: req.user.tenantId } }),
        prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId }, select: { kpiConfig: true } })
      ]);
      allSalaries = salaries; allFines = fines;
      kpiCfg = kpiConfig.oqi(settingsRow && settingsRow.kpiConfig);
    } catch (_) { /* jadval hali yaratilmagan */ }

    // Kompaniyaning oylik bo'yicha real xarajati: asosiy oylik + KPI bonus
    // + qo'shimcha bonus − jarimalar. ("Avans" alohida xarajat emas —
    // u shu summaning oldindan to'langan qismi, shuning uchun ayirilmaydi.)
    let totalSalaries = 0;
    if (isAdmin) {
      const finesByManager = {};
      for (const f of allFines) {
        finesByManager[f.managerId] = (finesByManager[f.managerId] || 0) + (f.amount || 0);
      }
      for (const s of allSalaries) {
        const gross = (s.baseSalary || 0) + (s.kpiBonus || 0) + (s.bonus || 0);
        totalSalaries += Math.max(gross - (finesByManager[s.managerId] || 0), 0);
      }
    }

    // ── Ombor · Mahsulot katalogi · Telefoniya ──
    // Tahlil oynasi shu paytgacha faqat sdelka/xarajat/oylik bilan ishlagan.
    // Ombor qoldig'i, mahsulot katalogi va qo'ng'iroqlar hech qayerda
    // ko'rinmasdi — natijada bu bo'limlar tizimdan uzilib qolgandi.
    let warehouseStats = { totalUnits: 0, productCount: 0, warehouseCount: 0, outOfStock: 0, estimatedValue: 0 };
    let catalogStats = { productCount: 0, avgPrice: 0, uncatalogedStockProducts: 0 };
    let telephonyStats = { totalCalls: 0, incoming: 0, outgoing: 0, missed: 0, answeredRate: 0, totalTalkMinutes: 0, avgDurationSec: 0, callsWithDeal: 0, avgAiScore: 0 };

    try {
      const [stocks, catalog] = await Promise.all([
        prisma.warehouseStock.findMany({ where: { tenantId: req.user.tenantId } }),
        prisma.productCatalog.findMany({ where: { tenantId: req.user.tenantId } })
      ]);

      // Ombor va katalogni bir-biriga bog'laydigan nuqta: qoldiqning
      // katalog narxi bo'yicha taxminiy qiymati. Katalogda yo'q mahsulotlar
      // alohida sanaladi — bu "ombor bilan katalog bir-biriga mos emas"
      // degan real muammoni ko'rsatadi.
      const priceByName = new Map();
      for (const p of catalog) priceByName.set(String(p.name || '').trim().toLowerCase(), p.price || 0);

      let estimatedValue = 0;
      const uncataloged = new Set();
      for (const s of stocks) {
        const key = String(s.productName || '').trim().toLowerCase();
        if (!key) continue;
        const price = priceByName.get(key);
        if (price === undefined) uncataloged.add(key);
        else estimatedValue += (s.stock || 0) * price;
      }

      warehouseStats = {
        totalUnits: stocks.reduce((sum, s) => sum + (s.stock || 0), 0),
        productCount: new Set(stocks.map(s => String(s.productName || '').trim().toLowerCase()).filter(Boolean)).size,
        warehouseCount: new Set(stocks.map(s => s.warehouse).filter(Boolean)).size,
        outOfStock: stocks.filter(s => (s.stock || 0) <= 0).length,
        estimatedValue
      };
      catalogStats = {
        productCount: catalog.length,
        avgPrice: catalog.length ? catalog.reduce((sum, p) => sum + (p.price || 0), 0) / catalog.length : 0,
        uncatalogedStockProducts: uncataloged.size
      };
    } catch (_) { /* jadval hali yaratilmagan */ }

    try {
      const callWhere = { tenantId: req.user.tenantId };
      if (where.createdAt) callWhere.createdAt = where.createdAt;
      // Faqat kerakli ustunlar — ilgari to'liq qator (transkript, AI matnlari
      // bilan) o'qilardi; katta tenantda bu megabaytlab keraksiz ma'lumot.
      const calls = await prisma.callLog.findMany({
        where: callWhere,
        select: { type: true, status: true, duration: true, dealId: true, aiScore: true }
      });

      const missed = calls.filter(c => c.status === 'missed' || c.type === 'missed').length;
      const answered = calls.filter(c => (c.duration || 0) > 0).length;
      const talkSec = calls.reduce((sum, c) => sum + (c.duration || 0), 0);
      const scored = calls.filter(c => typeof c.aiScore === 'number');

      telephonyStats = {
        totalCalls: calls.length,
        incoming: calls.filter(c => c.type === 'incoming').length,
        outgoing: calls.filter(c => c.type === 'outgoing').length,
        missed,
        answeredRate: calls.length ? Math.round((answered / calls.length) * 100) : 0,
        totalTalkMinutes: Math.round(talkSec / 60),
        avgDurationSec: calls.length ? Math.round(talkSec / calls.length) : 0,
        // Qo'ng'iroqni sdelkaga bog'laydigan ko'rsatkich — telefoniya
        // qancha real zakaz keltirganini ko'rsatadi.
        callsWithDeal: calls.filter(c => c.dealId).length,
        avgAiScore: scored.length ? Math.round((scored.reduce((sum, c) => sum + c.aiScore, 0) / scored.length) * 10) / 10 : 0
      };
    } catch (_) { /* jadval hali yaratilmagan */ }

    // ── 1. Marketing Ads Spent, CPL, ROI ──
    // CPL uchun to'g'ri denominator: marketing log'laridan leads summasi
    const mktLeadsWhere = { tenantId: req.user.tenantId }
    if (where.createdAt) {
      mktLeadsWhere.date = where.createdAt
    }
    let totalLeadsCreated = deals.length;
    try {
      const mktLeadsAgg = await prisma.marketingLog.aggregate({ _sum: { leads: true }, where: mktLeadsWhere });
      totalLeadsCreated = mktLeadsAgg._sum.leads || deals.length; // fallback to deals count
    } catch(e) {
      // Table might not exist yet
    }
    const cpl = totalLeadsCreated > 0 ? (totalMarketingExpenses / totalLeadsCreated) : 0;
    const marketingRoi = totalMarketingExpenses > 0 ? ((netProfit / totalMarketingExpenses) * 100) : 0;

    // ── 2. Cancellation (Otkaz) Metrics ──
    const canceledDeals = dlvDeals.filter(isDealCanceled);
    const totalCanceledCount = canceledDeals.length;
    const totalCanceledValue = canceledDeals.reduce((sum, d) => sum + (d.amount || 0), 0);
    const cancellationRate = totalOrders > 0 ? ((totalCanceledCount / totalOrders) * 100) : 0;
    // ── NASIYA / QARZDOR PORTFELI — butun vaqt bo'yicha ──
    // Qoldiq qarz "shu oy"ga emas, HOZIRGI holatga tegishli, shuning uchun
    // davr filtri qo'llanmaydi. Faqat qarzli bosqichlar (kind = nasiya /
    // debtor; kind yo'q eski bosqichlar nomidan taxmin qilinadi) va faqat
    // kerakli ustunlar so'raladi — ilgari butun Deal jadvali (barcha
    // maydonlar bilan) o'qilardi, faqat "desco/ishonch/baraka" deb NOMI
    // bo'yicha sanash uchun. Endi bo'linish BOSQICH bo'yicha umumiy:
    // har korxona o'z nasiya bosqichlarini (masalan "Nasiya Alif",
    // "Nasiya Uzum") nomlaydi, panel ularni avtomatik ko'rsatadi.
    const qarzliDealsAll = fx.normalizeDeals(await prisma.deal.findMany({
      where: {
        tenantId: req.user.tenantId,
        stage: { OR: [{ kind: { in: ['nasiya', 'debtor'] } }, { kind: null }] }
      },
      select: {
        amount: true, paidAmount: true, currency: true, createdAt: true,
        stage: { select: { id: true, name: true, kind: true, color: true } }
      }
    })).filter(d => stageKinds.qarzliMi(d.stage));

    const nasiyaByStageMap = new Map();
    for (const d of qarzliDealsAll) {
      const st = d.stage;
      const cur = nasiyaByStageMap.get(st.id) || {
        stageId: st.id, name: st.name, kind: stageKinds.kindOf(st), color: st.color || '#8B5CF6',
        count: 0, amount: 0, paid: 0, remaining: 0
      };
      cur.count += 1;
      cur.amount += d.amount || 0;
      cur.paid += d.paidAmount || 0;
      cur.remaining += Math.max((d.amount || 0) - (d.paidAmount || 0), 0);
      nasiyaByStageMap.set(st.id, cur);
    }
    const nasiyaByStage = [...nasiyaByStageMap.values()].sort((a, b) => b.amount - a.amount);

    // "Nasiya" kartasi — faqat nasiya turidagi bosqichlar (qarzdor alohida
    // "Qarzdorlar" bo'limida ko'rinadi).
    const nasiyaDealsAll = qarzliDealsAll.filter(d => stageKinds.isNasiya(d.stage));
    const totalNasiyaCount = nasiyaDealsAll.length;
    const totalNasiyaAmount = nasiyaDealsAll.reduce((sum, d) => sum + (d.amount || 0), 0);
    const totalNasiyaPaid = nasiyaDealsAll.reduce((sum, d) => sum + (d.paidAmount || 0), 0);
    const totalNasiyaRemaining = Math.max(0, totalNasiyaAmount - totalNasiyaPaid);

    // hali qo'lga tegmagan — shu qoldiq Kassadan ayiriladi.
    //
    // TUZATISH: ilgari bu yerda faqat totalNasiyaRemaining (Nasiya
    // bosqichidagi qoldiq) ayirilardi. Qarzdor bosqichidagi sdelkaning
    // to'lanmagan qismi esa kassada turaverardi — ya'ni hali olinmagan
    // pul "bor" bo'lib ko'rinardi. Endi ikkalasi ham (dealDebt) ayiriladi:
    //   Kassa = Sof foyda − (nasiya + qarzdor qoldig'i) − qo'lda yozilgan qarz
    const kassaBalance = netProfit - dealDebt - totalClientDebt;
    const kassaInflow = totalRevenue;

    // Yetkazib berishdagi buyurtmalar — yetkazib berish voronkasida hali
    // yakunlanmagan (yutilmagan va bekor qilinmagan) sdelkalar. Ilgari
    // bosqich NOMIDA "99%" yoki "shopir" qidirilardi — faqat bitta
    // korxonaning nomlariga mos kelardi.
    const deliveryInProgress = dlvDeals.filter(d => !isWonDeal(d) && !isDealCanceled(d));
    const countShopir = deliveryInProgress.length;
    const amountShopir = deliveryInProgress.reduce((sum, d) => sum + (d.amount || 0), 0);

    // "100% zakaz" = davrda yutilgan sotuv sdelkalari (bosqich bayrog'i bo'yicha).
    const count100Zakaz = wonDeals.length;
    const amount100Zakaz = wonDeals.reduce((sum, d) => sum + (d.amount || 0), 0);
    const shopirDeals = deliveryInProgress.map(d => ({
      id: d.id,
      title: d.title || 'Zakaz #' + d.id,
      amount: d.amount || 0,
      paidAmount: d.paidAmount || 0,
      debt: getDebtBalance(d),
      clientName: d.client?.name || 'Mijoz',
      clientPhone: d.client?.phone || '—',
      clientCity: d.client?.city || d.client?.companyAddress || "Manzil ko'rsatilmagan",
      managerName: d.manager?.fullName || d.manager?.name || 'Biriktirilmagan',
      date: d.createdAt ? d.createdAt.toISOString().slice(0, 10) : ''
    }));

    // Davr bo'yicha hali ishlanmagan / boshlang'ich bosqichdagi yangi qoldiq leadlar
    // "Ishlanmagan" lead — bosqich TURI "yangi" (nomi emas) yoki hali
    // hech kimga biriktirilmagan ochiq sdelka.
    const isUnworkedLead = d =>
      stageKinds.kindOf(d.stage) === 'new' || (!d.managerId && (d.status === 'new' || d.status === 'open'));
    const unworkedLeadsCount = salesDealsCreatedInPeriod.filter(isUnworkedLead).length;

    // ── 4. Geografik Tahlil (Sales by City) ──
    const cityMap = {};
    deals.forEach(d => {
      const city = d.client?.city || "Noma'lum";
      if (!cityMap[city]) {
        cityMap[city] = { count: 0, revenue: 0 };
      }
      cityMap[city].count += 1;
      cityMap[city].revenue += getEffectivePaid(d);
    });
    const geographicSales = Object.entries(cityMap)
      .map(([city, data]) => ({ city, count: data.count, revenue: data.revenue }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);

    // ── 5. Salesforce Pipeline Forecast ──
    // Prognoz — bosqich TURI bo'yicha ehtimollik (nom bo'yicha emas; mijoz
    // o'z bosqichini qo'shsa (kind = null) standart 10% olinadi).
    const FORECAST_PROBABILITY = { new: 0.15, negotiation: 0.35, callback: 0.25, no_answer: 0.1, nasiya: 0.85, debtor: 0.85, won: 1.0, lost: 0 };
    let pipelineForecastValue = 0;
    deals.forEach(d => {
      let probability;
      if (isWonDeal(d)) probability = 1.0;
      else if (isDealCanceled(d)) probability = 0.0;
      else {
        const k = stageKinds.kindOf(d.stage);
        probability = (k && FORECAST_PROBABILITY[k] !== undefined) ? FORECAST_PROBABILITY[k] : 0.1;
      }
      const remainingToCollect = Math.max((d.amount || 0) - (d.paidAmount || 0), 0);
      pipelineForecastValue += (remainingToCollect * probability);
    });

    // ── 6. Managers Detailed Performance KPIs ──
    const allUsers = await prisma.user.findMany({
      where: {
        tenantId: req.user.tenantId
      },
      select: {
        id: true,
        fullName: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        moizvonkiAccount: true
      },
      orderBy: { id: 'asc' }
    });

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const managerPerformance = {};
    allUsers.forEach(u => {
      managerPerformance[u.id] = {
        id: u.id,
        name: u.fullName || u.email || 'Menejer',
        email: u.email,
        role: u.role,
        isActive: u.isActive !== false,
        moizvonkiAccount: u.moizvonkiAccount || '',
        totalCount: 0,
        wonCount: 0,
        wonValue: 0,
        canceledCount: 0,
        todayCount: 0,
        todayWonCount: 0,
        todayWonValue: 0
      };
    });

    deals.forEach(d => {
      if (!d.managerId) return; // Skip unassigned
      const m = managerPerformance[d.managerId];
      if (m) {
        m.totalCount += 1;
        if (isWonDeal(d)) {
          m.wonCount += 1;
          m.wonValue += (d.amount || 0);
        }
        if (isDealCanceled(d)) {
          m.canceledCount += 1;
        }

        // Calculate today's orders/deals count
        const dealDate = d.createdAt ? new Date(d.createdAt) : null;
        if (dealDate && dealDate >= todayStart) {
          m.todayCount += 1;
          if (isWonDeal(d)) {
            m.todayWonCount += 1;
            m.todayWonValue += (d.amount || 0);
          }
        }
      }
    });

    const managersList = Object.values(managerPerformance).map((m, idx) => {
      const salaryRecord = allSalaries.find(s => s.managerId === m.id);

      // Admin sotuvchi hisoblanmaydi; qolgan xodimlar uchun haqiqiy yutgan
      // sdelkalar soni ishlatiladi. Oylik/bonus/avans faqat DB dagi
      // ManagerSalary yozuvidan olinadi — yozuv bo'lmasa 0 (soxta default yo'q).
      const wonCount = m.role === 'admin' ? 0 : (m.wonCount || 0);
      // Summa ham son bilan BIRGA nolga tenglashtiriladi. Ilgari faqat
      // wonCount nolga tushardi, wonValue esa `...m` orqali o'tib ketardi —
      // natijada Oylik & KPI jadvalida admin uchun "0 ta sotuv, 17 000 000
      // so'm" degan bir-biriga zid qator chiqardi.
      const wonValue = m.role === 'admin' ? 0 : (m.wonValue || 0);

      // KPI = yutilgan sdelka × Sozlamalardagi stavka (kpiConfig.perDeal),
      // agar ManagerSalary'da aniq kpiBonus qayd etilmagan bo'lsa.
      const defaultKpi = m.role === 'admin' ? 0 : (wonCount * kpiCfg.perDeal);

      const baseSalary = salaryRecord?.baseSalary || 0;
      const advance = salaryRecord?.advance || 0;
      const bonus = salaryRecord?.bonus || 0;
      const kpiBonus = (salaryRecord?.kpiBonus !== undefined && salaryRecord?.kpiBonus !== null && salaryRecord?.kpiBonus > 0)
        ? salaryRecord.kpiBonus
        : defaultKpi;

      const mgrFines = allFines.filter(f => f.managerId === m.id);
      const totalFines = mgrFines.reduce((s, f) => s + f.amount, 0);

      // Qoldiq (Jami Oylik) = Asosiy Maosh + KPI + Bonus − Avans − Jarima
      const totalSalary = baseSalary + kpiBonus + bonus - totalFines - advance;

      return {
        ...m,
        wonCount,
        wonValue,
        baseSalary,
        advance,
        bonus,
        kpiBonus,
        totalFines,
        fines: mgrFines,
        totalSalary
      };
    });

    // ── 7. Funnel conversion stages (Real-Time Pipeline Tracking) ──
    // Voronka qadamlari — bosqich TURI (kind) bo'yicha. Mijoz bosqichni
    // qayta nomlasa ham ("Peregavor" → "Muzokara") hisob buzilmaydi.
    const countKind = (k) => salesDealsCreatedInPeriod.filter(d => stageKinds.kindOf(d.stage) === k).length;
    const funnelStages = {
      yangi: countKind('new'),
      qaytaAloqa: countKind('callback'),
      kotarilmadi: countKind('no_answer'),
      peregavor: countKind('negotiation'),
      won: salesDealsCreatedInPeriod.filter(isWonDeal).length,
      lost: salesDealsCreatedInPeriod.filter(isDealCanceled).length,
      total: salesDealsCreatedInPeriod.length
    };

    // ── 8. "Lead Holati" paneli — bosqichlar kesimi ──
    // Qatorlar korxonaning haqiqiy voronka bosqichlaridan quriladi
    // (qarang: buildLeadStatus). Bosqich qo'shildi/o'chirildi/qayta
    // nomlandi — panel avtomatik ergashadi, hech qayerda bosqich nomi
    // bo'yicha taxmin qilinmaydi.
    const leadStatus = await buildLeadStatus(
      prisma,
      req.user.tenantId,
      salesDealsCreatedInPeriod,
      totalLeads,
      dlvPipelineIds
    );

    res.json({
      // Pul summalari shu valyutada (Sozlamalar → Valyuta). Oylik/KPI/jarima
      // maydonlari (totalSalaries, managersList[].baseSalary...) — DOIM so'mda.
      currency: fx.currency,
      totalContacts,
      noPhoneContacts,
      totalCompanies,
      openDealsCount,
      monthlyRevenue,
      pendingTasksCount,
      totalLeads,
      totalOrders,
      totalRevenue,
      totalDebt,
      totalExpenses,
      totalSalaries,
      totalCostPrice,
      netProfit,
      totalClientDebt,
      manualDebt,
      dealDebt,
      won,
      lost,
      pendingCallbacks,
      totalMarketingExpenses,
      expenseByCategory: expenseByCategory || {},
      cpl,
      marketingRoi,
      totalCanceledCount,
      totalCanceledValue,
      cancellationRate,
      // Nasiya/qarzdor portfeli bosqichlar kesimida (umumiy — har korxona
      // o'z bosqichlari bilan): [{stageId, name, kind, color, count, amount, paid, remaining}]
      nasiyaByStage,
      totalNasiyaCount,
      totalNasiyaAmount,
      totalNasiyaPaid,
      totalNasiyaRemaining,
      // Yetkazib berishdagi (hali yakunlanmagan) buyurtmalar
      delivery: { count: countShopir, amount: amountShopir, deals: shopirDeals },
      unworkedLeadsCount,
      zakaz100: { count: count100Zakaz, amount: amount100Zakaz },
      // Kassa = Sof foyda − sdelkalardagi to'lanmagan qoldiq (davr, nasiya +
      // qarzdor bosqichlari) − qo'lda yozilgan mijoz qarzi. Modal va
      // Diagnostika AYNAN shu ikki maydondan foydalanadi (dealDebt, totalClientDebt).
      kassaBalance,
      kassaInflow,
      kassaOutflow: totalExpenses,
      kpiPerDeal: kpiCfg.perDeal,
      geographicSales,
      pipelineForecastValue,
      // SECURITY: managersList'da har bir xodimning email/baseSalary/
      // advance/bonus/kpiBonus/totalFines/fines/totalSalary maydonlari bor —
      // bu faqat Oylik/KPI bo'limiga ruxsati borlar ko'rishi kerak bo'lgan
      // maxfiy HR ma'lumot (admin doim; manager — admin KPI bo'limini
      // cheklamagan bo'lsa). Qolganlar uchun shu maydonlar olib tashlanadi
      // (performans ko'rsatkichlari — wonCount, totalCount — qoladi).
      managersList: hasSectionAccess(req.user, 'kpi')
        ? managersList
        : managersList.map(({ email, baseSalary, advance, bonus, kpiBonus, totalFines, fines, totalSalary, ...rest }) => rest),
      funnelStages,
      leadStatus,
      sourcesCount,
      sourceBreakdown,
      warehouseStats,
      catalogStats,
      telephonyStats
    });
  } catch (error) {
    // Xato — haqiqiy 5xx. Ilgari 200 + hammasi 0 qaytarilardi: baza
    // ishlamay qolsa Tahlil "savdo yo'q" deb ko'rsatib turardi, interfeys
    // esa buni xato deb bilmasdi. Endi sahifa "Yuklashda xato / Qayta
    // urinish" kartasini ko'rsatadi.
    return sendServerError(res, error, "Tahlil ma'lumotini hisoblab bo'lmadi");
  }
})

// Sales grouped by day for current month / range
router.get('/sales-by-manager', async (req, res, next) => {
  try {
    const isAdmin = req.user && req.user.role === 'admin';
    const where = buildWhere(req.query.filter, req);
    if (!isAdmin) where.managerId = req.userId;

    const deals = (await fxOf(req)).normalizeDeals(await prisma.deal.findMany({
      where,
      select: {
        amount: true,
        paidAmount: true,
        currency: true,
        status: true,
        createdAt: true,
        // isWonDeal() bosqichning isWon bayrog'iga qaraydi — shuning
        // uchun uni ham tanlash shart.
        stage: { select: { name: true, kind: true, isWon: true } }
      },
      orderBy: { createdAt: 'asc' }
    }));

    let startDate = new Date();
    startDate.setDate(1);
    let endDate = new Date();

    // Grafik o'qi ma'lumot bilan AYNAN bir xil davrni ishlatadi
    // (utils/dateRange.js). Ilgari "hafta" o'qi 7 kunlik sirpanuvchi edi,
    // ma'lumot esa dushanbadan — dushanbagacha bo'lgan kunlar 0 ko'rinardi.
    const grafikDavri = getDateRange(req.query.filter, req.query);
    if (grafikDavri) {
      startDate = grafikDavri.gte;
      endDate = grafikDavri.lte;
    } else {
      if (deals.length > 0) {
        const dealDates = deals.map(d => new Date(d.createdAt)).filter(d => !isNaN(d));
        if (dealDates.length > 0) {
          const minDealDate = new Date(Math.min(...dealDates));
          const maxDealDate = new Date(Math.max(...dealDates));
          startDate = new Date(minDealDate.getFullYear(), minDealDate.getMonth(), minDealDate.getDate(), 0, 0, 0);
          endDate = new Date(maxDealDate.getFullYear(), maxDealDate.getMonth(), maxDealDate.getDate(), 23, 59, 59);
        }
      }
    }

    // VAQT ZONASI XATOSI (tuzatildi): kunlar kaliti `toISOString()` orqali
    // — ya'ni UTC bo'yicha — yasalardi, sdelka sanasi ham shunday olinardi,
    // lekin oraliq chegaralari MAHALLIY yarim tundan boshlanardi. Toshkent
    // UTC+5 bo'lgani uchun mahalliy 3-sentabr 00:00 → UTC'da "2026-09-02"
    // kaliti chiqar, bugungi sdelka esa "2026-09-03" kalitini izlardi —
    // hech biri mos kelmay, grafik doim BO'SH (0 UZS) ko'rinardi.
    // Endi ikkala tomon ham mahalliy (biznes) sana bo'yicha hisoblanadi.
    const localDateKey = (d) => {
      const dt = new Date(d);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const day = String(dt.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    const dailyData = {};
    const temp = new Date(startDate);
    temp.setHours(0, 0, 0, 0);
    const endMidnight = new Date(endDate);
    endMidnight.setHours(23, 59, 59, 999);

    while (temp <= endMidnight) {
      const dateStr = localDateKey(temp);
      dailyData[dateStr] = { date: dateStr, day: temp.getDate(), sales: 0, debt: 0, count: 0 };
      temp.setDate(temp.getDate() + 1);
    }

    for (const d of deals) {
      if (!d.createdAt) continue;
      const dateStr = localDateKey(d.createdAt);
      if (dailyData[dateStr]) {
        // Yutilgan sdelka ta'rifi butun tizimda bitta joyda (dealStatus.js) —
        // bu yerda ilgari alohida kalit-so'zlar ro'yxati bor edi, shuning
        // uchun grafik Tahlildagi "Zakazlar" soni bilan mos kelmasligi mumkin edi.
        if (isWonDeal(d)) {
          dailyData[dateStr].sales += (d.amount || 0);
          dailyData[dateStr].count += 1;   // grafik izohidagi "N ta zakaz" uchun
          // Qarz — KPI bilan bir xil qoida: faqat nasiya/qarzdor bosqichlaridagi qoldiq
          // ("100% Zakaz" — to'liq to'langan deb hisoblanadi, getEffectivePaid kabi)
          if (stageKinds.qarzliMi(d.stage)) dailyData[dateStr].debt += Math.max(0, (d.amount || 0) - (d.paidAmount || 0));
        }
      }
    }

    const result = Object.values(dailyData);

    res.json(result);
  } catch (error) {
    return sendServerError(res, error, "Kunlik savdo grafigini hisoblab bo'lmadi");
  }
})

// Mahsulot nomi tahlili — src/utils/product.js (Deal.quantity bilan birga)
const { parseProduct } = require('../utils/product');

// Product popularity (Mahsulotlar ulushi — 36 ta zakaz va 122 300 000 UZS)
router.get('/product-popularity', async (req, res, next) => {
  try {
    const isAdmin = req.user && req.user.role === 'admin';
    const where = buildWhere(req.query.filter, req);
    if (!isAdmin) where.managerId = req.userId;

    const deals = (await fxOf(req)).normalizeDeals(await prisma.deal.findMany({
      where,
      select: {
        productName: true,
        amount: true,
        currency: true,
        createdAt: true,
        status: true,
        stage: { select: { name: true, kind: true, isWon: true } }
      }
    }));

    // Yutilgan sdelka ta'rifi — butun tizimda bitta (utils/dealStatus.js).
    // Ilgari bu yerda bosqich nomidagi "selo/desco/ishonch/baraka/shopir"
    // kalit so'zlari ishlatilardi — "Mahsulotlar ulushi" hech qachon
    // "Zakazlar" kartasiga mos kelmasdi.
    const wonDeals = deals.filter(isWonDeal);

    const map = {};
    for (const d of wonDeals) {
      const { name, qty } = parseProduct(d.productName);
      if (!name) continue;

      if (!map[name]) map[name] = { count: 0, totalAmount: 0 };
      map[name].count += qty;
      map[name].totalAmount += d.amount || 0;
    }

    const totalQty = Object.values(map).reduce((s, v) => s + v.count, 0);
    const result = Object.entries(map)
      .map(([product, v]) => ({
        product,
        count: v.count,
        totalAmount: v.totalAmount,
        pct: totalQty > 0 ? Math.round((v.count / totalQty) * 100) : 0
      }))
      .sort((a, b) => b.count - a.count);

    res.json(result);
  } catch (error) {
    return sendServerError(res, error, "Mahsulotlar ulushini hisoblab bo'lmadi");
  }
});

// Today's tasks
router.get('/today-tasks', async (req, res, next) => {
  try {
    const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0)
    const endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999)

    const where = {
      completed: false,
      tenantId: req.user.tenantId,
      OR: [
        { dueDate: { lte: endOfDay } },
        { dueDate: null }
      ]
    }
    if (req.user?.role !== 'admin') where.assignedToId = req.userId

    const tasks = await prisma.task.findMany({
      where,
      include: {
        assignedTo: { select: { id: true, fullName: true, email: true, role: true } },
        deal: {
          select: {
            id: true,
            productName: true,
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
          }
        },
        client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } }
      },
      orderBy: { dueDate: 'asc' }
    })
    
    const enriched = tasks.map(t => {
      const client = t.client || t.deal?.client || null;
      return {
        ...t,
        clientId: client ? client.id : null,
        client: client
      };
    });
    
    res.json(enriched)
  } catch (error) {
    return sendServerError(res, error, "Bugungi vazifalarni yuklab bo'lmadi");
  }
})

// ── Operator's own work summary (tasks/leads/deals) — operator dashboard
// shows this instead of company-wide financial figures, since revenue and
// profit aren't operator-facing metrics. Scoped strictly to req.userId. ──
router.get('/operator-summary', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId
    const userId = req.userId

    const [tasksTotal, tasksOpen, tasksCompleted, deals] = await Promise.all([
      prisma.task.count({ where: { tenantId, assignedToId: userId } }),
      prisma.task.count({ where: { tenantId, assignedToId: userId, completed: false } }),
      prisma.task.count({ where: { tenantId, assignedToId: userId, completed: true } }),
      prisma.deal.findMany({ where: { tenantId, managerId: userId }, select: { id: true, status: true, clientId: true } })
    ])

    const dealsWon = deals.filter(d => d.status === 'won').length
    const dealsLost = deals.filter(d => d.status === 'lost').length
    const dealsInProgress = deals.length - dealsWon - dealsLost
    const leadsWorked = new Set(deals.map(d => d.clientId).filter(Boolean)).size

    res.json({
      tasksTotal, tasksOpen, tasksCompleted,
      leadsWorked,
      dealsTotal: deals.length,
      dealsWon, dealsLost, dealsInProgress
    })
  } catch (error) { next(error) }
})

// ── OPERATORLAR BO'YICHA KUNLIK LEAD/OTKAZ TAHLILI ────────────────
// Tanlangan davrda (bugun/kecha/7kun/oy/oraliq) har bir operator nechta
// lead bilan ishlagani, nechtasi otkazga ketgani va samaradorligi.
//
// "Ishlangan lead" ta'rifi kompaniya sozlamasidan olinadi (leadAnalyticsMode):
//   • 'activity' (standart) — o'sha davrda YARATILGAN yoki bosqichi
//     O'ZGARGAN (harakat qilingan) sdelkalar. "Kunlik faollik"ka mos.
//   • 'created' — faqat o'sha davrda yaratilgan (kelgan) yangi leadlar.
// "Yo'qotilgan" — isLost bosqichidagi (otkaz) sdelkalar (bosqich bayrog'iga
// qarab, nom emas — har qanday kompaniya nomiga to'g'ri ishlaydi).
// Samaradorlik = (ishlangan − yo'qotilgan) / ishlangan × 100.
router.get('/operator-leads', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const settings = await prisma.companySettings.findFirst({ where: { tenantId } }).catch(() => null);
    const mode = (settings && settings.leadAnalyticsMode === 'created') ? 'created' : 'activity';

    const range = getDateRange(req.query.filter || 'today', req.query); // {gte,lte} | undefined

    const where = { tenantId };
    if (range) {
      if (mode === 'created') {
        where.createdAt = { gte: range.gte, lte: range.lte };
      } else {
        // Faollik: o'sha davrda yaratilgan YOKI bosqichi o'zgargan sdelkalar
        where.OR = [
          { createdAt: { gte: range.gte, lte: range.lte } },
          { stageUpdatedAt: { gte: range.gte, lte: range.lte } }
        ];
      }
    }

    const [deals, users] = await Promise.all([
      prisma.deal.findMany({
        where,
        select: { managerId: true, status: true, stage: { select: { isLost: true } } }
      }).catch(() => []),
      prisma.user.findMany({
        where: { tenantId, isActive: true },
        select: { id: true, fullName: true, name: true, role: true, avatar: true }
      }).catch(() => [])
    ]);

    const roleLabel = (r) => r === 'admin' ? 'Administrator' : (r === 'operator' ? 'Operator' : 'Menejer');
    const byId = new Map();
    for (const u of users) {
      byId.set(u.id, { id: u.id, name: u.fullName || u.name || 'Nomsiz', role: roleLabel(u.role), avatar: u.avatar || null, worked: 0, lost: 0 });
    }
    for (const d of deals) {
      if (!d.managerId) continue;
      let row = byId.get(d.managerId);
      if (!row) { row = { id: d.managerId, name: 'Nomsiz', role: 'Menejer', avatar: null, worked: 0, lost: 0 }; byId.set(d.managerId, row); }
      row.worked++;
      if (isLostDeal(d)) row.lost++;
    }

    const operators = [...byId.values()]
      .map(r => ({ ...r, efficiency: r.worked > 0 ? Math.round((r.worked - r.lost) / r.worked * 100) : 0 }))
      .sort((a, b) => b.worked - a.worked || a.name.localeCompare(b.name));

    const totalWorked = operators.reduce((s, r) => s + r.worked, 0);
    const totalLost = operators.reduce((s, r) => s + r.lost, 0);
    const efficiency = totalWorked > 0 ? Math.round((totalWorked - totalLost) / totalWorked * 100) : 0;

    res.json({ mode, summary: { worked: totalWorked, lost: totalLost, efficiency }, operators });
  } catch (error) { next(error) }
});

// GET /api/dashboard/operator-workload — Operatorlar bo'yicha kunlik leadlar va
// sdelkalar tahlili: bugun berilgan + kun bo'yi ishlangan + kechadan qolgan ochiq
// leadlar (src/services/operatorDailyService.js). Barcha xodimlarning mijozlari
// (ism, telefon) — faqat admin va menejer.
router.get('/operator-workload', async (req, res, next) => {
  try {
    if (!['admin', 'manager'].includes(req.user.role)) return res.status(403).json({ message: "Bu tahlilni ko'rishga ruxsatingiz yo'q" });
    const { filter = 'today', startDate, endDate } = req.query;
    res.json(await require('../services/operatorDailyService').computeOperatorDaily(req.user.tenantId, { filter, startDate, endDate }));
  } catch (error) { next(error) }
});

// Rejimni o'zgartirish (faqat admin) — "har bir kompaniya o'zi sozlaydi".
router.patch('/operator-leads-mode', async (req, res, next) => {
  try {
    if (!req.user || req.user.role !== 'admin') return res.status(403).json({ message: 'Faqat administrator sozlay oladi' });
    const tenantId = req.user.tenantId;
    const mode = req.body && req.body.mode === 'created' ? 'created' : 'activity';
    await prisma.companySettings.upsert({ where: { tenantId }, update: { leadAnalyticsMode: mode }, create: { tenantId, leadAnalyticsMode: mode } });
    res.json({ message: 'Saqlandi', mode });
  } catch (error) { next(error) }
});

// Bitta operatorning tanlangan davrdagi leadlari (— "Batafsil" oynasi).
router.get('/operator-leads/:userId', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const userId = Number(req.params.userId);
    if (!userId) return res.json({ deals: [] });
    // F-14 (IDOR): boshqa xodimning sdelkalari (mahsulot, mijoz, summa)
    // ro'yxatini admin va (operatorlarni nazorat qiluvchi) manager ko'radi;
    // operator — faqat o'zinikini. Xodim shu kompaniyaniki bo'lishi shart.
    const target = await prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true } });
    if (!target) return res.status(404).json({ message: 'Xodim topilmadi' });
    if (!['admin', 'manager'].includes(req.user.role) && userId !== req.user.id) {
      return res.status(403).json({ message: "Boshqa xodimning leadlarini ko'rishga ruxsatingiz yo'q" });
    }
    const settings = await prisma.companySettings.findFirst({ where: { tenantId } }).catch(() => null);
    const mode = (settings && settings.leadAnalyticsMode === 'created') ? 'created' : 'activity';
    const range = getDateRange(req.query.filter || 'today', req.query);
    const where = { tenantId, managerId: userId };
    if (range) {
      if (mode === 'created') where.createdAt = { gte: range.gte, lte: range.lte };
      else where.OR = [
        { createdAt: { gte: range.gte, lte: range.lte } },
        { stageUpdatedAt: { gte: range.gte, lte: range.lte } }
      ];
    }
    const deals = (await fxOf(req)).normalizeDeals(await prisma.deal.findMany({
      where,
      select: {
        id: true, productName: true, status: true, amount: true, currency: true, createdAt: true,
        client: { select: { name: true } },
        stage: { select: { name: true, isLost: true } }
      },
      orderBy: { stageUpdatedAt: 'desc' },
      take: 100
    }).catch(() => []));
    res.json({
      deals: deals.map(d => ({
        id: d.id,
        productName: d.productName || 'Nomsiz',
        client: (d.client && d.client.name) || '',
        stage: (d.stage && d.stage.name) || '',
        lost: isLostDeal(d),
        amount: d.amount || 0
      }))
    });
  } catch (error) { next(error) }
});

// ── Instagram leads stats ──
// ── Instagram leads stats ──
router.get('/instagram-stats', require('../config/edition').requireModule('instagram'), async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const where = buildWhere(req.query.filter, req);
    const msgWhere = { tenantId };
    let mktWhere = { channel: 'instagram', tenantId };
    if (where.createdAt) {
      msgWhere.timestamp = where.createdAt;
      mktWhere.date = where.createdAt;
    }

    const clientWhere = { instagramId: { not: null }, tenantId };
    if (where.createdAt) {
      clientWhere.createdAt = where.createdAt;
    }

    const [totalMessages, incomingMessages, linkedClients, mktLogs, messages, clientsWithDeals, newClients] = await Promise.all([
      prisma.instagramMessage.count({ where: msgWhere }),
      prisma.instagramMessage.count({ where: { ...msgWhere, isOutgoing: false } }),
      prisma.contact.count({ where: { instagramId: { not: null }, tenantId } }),
      prisma.marketingLog.findMany({ where: mktWhere, select: { spent: true, leads: true } }),
      prisma.instagramMessage.findMany({
        where: msgWhere,
        orderBy: { timestamp: 'asc' },
        select: { text: true, senderId: true, recipientId: true, timestamp: true, contactId: true, isOutgoing: true }
      }),
      prisma.contact.findMany({
        where: { instagramId: { not: null }, tenantId },
        select: {
          id: true,
          deals: {
            select: {
              productName: true,
              amount: true,
              notes: true,
              status: true,
              stage: {
                select: { name: true }
              }
            }
          }
        }
      })
    ]);

    const igSpent = mktLogs.reduce((s, l) => s + (l.spent || 0), 0);
    const igLeads = mktLogs.reduce((s, l) => s + (l.leads || 0), 0);
    const igCpl = igLeads > 0 ? igSpent / igLeads : 0;

    // Advanced Text & Deal Analytics
    const dailyChatsMap = {};
    const dailyWritersMap = {};
    const clientMessages = {};

    messages.forEach(msg => {
      if (!msg.clientId) return;
      
      const date = new Date(msg.timestamp);
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;

      if (!dailyChatsMap[dateStr]) {
        dailyChatsMap[dateStr] = new Set();
      }
      dailyChatsMap[dateStr].add(msg.clientId);

      // Yozgan yagona mijozlar (incoming messages only)
      if (!msg.isOutgoing) {
        if (!dailyWritersMap[dateStr]) {
          dailyWritersMap[dateStr] = new Set();
        }
        dailyWritersMap[dateStr].add(msg.clientId);
      }

      if (!msg.isOutgoing && msg.text) {
        if (!clientMessages[msg.clientId]) {
          clientMessages[msg.clientId] = [];
        }
        clientMessages[msg.clientId].push(msg.text.toLowerCase());
      }
    });

    const dailyActiveChats = Object.entries(dailyChatsMap).map(([date, clientsSet]) => ({
      date,
      count: clientsSet.size
    })).sort((a, b) => a.date.localeCompare(b.date));

    // Ensure all active chat dates exist in dailyWritersMap for alignment
    Object.keys(dailyChatsMap).forEach(dateStr => {
      if (!dailyWritersMap[dateStr]) {
        dailyWritersMap[dateStr] = new Set();
      }
    });

    const dailyIncomingWriters = Object.entries(dailyWritersMap).map(([date, clientsSet]) => ({
      date,
      count: clientsSet.size
    })).sort((a, b) => a.date.localeCompare(b.date));

    const totalDays = dailyIncomingWriters.length;
    const totalWritersSum = dailyIncomingWriters.reduce((sum, item) => sum + item.count, 0);
    const averageWritersPerDay = totalDays > 0 ? Math.round(totalWritersSum / totalDays) : 0;

    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const todayWritersCount = dailyWritersMap[todayStr] ? dailyWritersMap[todayStr].size : 0;

    let nasiyaCount = 0;
    let naqdCount = 0;
    let unspecifiedCount = 0;

    let count3Func = 0;
    let count6Func = 0;
    let countOyoq = 0;
    let countHadiya = 0;
    let countOtherProduct = 0;

    let purchaseCount = 0;
    let inquiryCount = 0;
    let otherCount = 0;

    let lostPriceCount = 0;
    let lostDeliveryCount = 0;
    let lostThinkingCount = 0;
    let lostLateResponseCount = 0;
    let lostOtherCount = 0;

    const isDealCanceled = isLostDeal;

    const sampleOpinions = [];

    if (Array.isArray(clientsWithDeals)) {
      clientsWithDeals.forEach(client => {
        const texts = clientMessages[client.id] || [];
        const combinedText = texts.join(' ');
        const deals = client.deals || [];

        // 1. Payment Preference (Nasiya vs Naqd)
        const hasNasiyaKeywords = /nasiya|muddatli|bo'lib|bolib|kredit|oyiga|oyma|ijara|variant|rassrochka|рассрочка|кредит|насия|булиб|бўлиб|ойига|oylik/i.test(combinedText);
        const hasNaqdKeywords = /naqd|naqt|click|payme|karta|plastik|terminal|bitta to'lov|naxt|dostavka payt|yetib borganda|kuryerga|cash|накт|нақд|клик|пейми|карта|пластик|курьерга|нақт/i.test(combinedText);
        
        // Bosqich bo'yicha — TURI (kind), nomi emas; izoh/mahsulot matni —
        // erkin matn bo'lgani uchun kalit so'zlar bilan qoladi.
        const hasNasiyaDeal = deals.some(d => {
          const notes = (d.notes || '').toLowerCase();
          const prodName = (d.productName || '').toLowerCase();
          return stageKinds.qarzliMi(d.stage) || /nasiya|muddatli|bo'lib|bolib|kredit|oyiga/i.test(notes) || /nasiya|muddatli|bo'lib|bolib|kredit/i.test(prodName);
        });
        const hasNaqdDeal = deals.some(d => {
          const notes = (d.notes || '').toLowerCase();
          return (isWonDeal(d) && !stageKinds.qarzliMi(d.stage)) || /naqd|naqt|click|payme|karta|plastik/i.test(notes);
        });

        if (hasNasiyaDeal || hasNasiyaKeywords) {
          nasiyaCount++;
        } else if (hasNaqdDeal || hasNaqdKeywords) {
          naqdCount++;
        } else {
          unspecifiedCount++;
        }

        // 2. Product Interests
        const has6Func = /6-funksiyalik|6-funksiya|6 talik|6-talik|6 lik|6lik|6 ta|olti talik|6-ta|massajor 6|е6/i.test(combinedText) ||
                         deals.some(d => /6-funksiyalik|6-funksiya|6 talik|6-talik|6 lik|6lik|6 ta|olti talik|6-ta|massajor 6|е6/i.test(d.productName || ''));
        const has3Func = /3-funksiyalik|3-funkiyalik|3-funksiya|3 talik|3-talik|3 lik|3lik|3 ta|uch talik|3-ta/i.test(combinedText) ||
                         deals.some(d => /3-funksiyalik|3-funkiyalik|3-funksiya|3 talik|3-talik|3 lik|3lik|3 ta|uch talik|3-ta/i.test(d.productName || ''));
        const hasOyoq = /oyoq|nog|stup|tavon/i.test(combinedText) ||
                        deals.some(d => /oyoq|nog|stup|tavon/i.test(d.productName || ''));
        const hasHadiya = /hadiya|hadya|sovg'a|sovga|toplam|to'plam/i.test(combinedText) ||
                          deals.some(d => /hadiya|hadya|sovg'a|sovga|toplam|to'plam/i.test(d.productName || ''));

        let matched = false;
        if (has6Func) {
          count6Func++;
          matched = true;
        }
        if (has3Func) {
          count3Func++;
          matched = true;
        }
        if (hasOyoq) {
          countOyoq++;
          matched = true;
        }
        if (hasHadiya) {
          countHadiya++;
          matched = true;
        }

        if (!matched && (combinedText.trim().length > 0 || deals.length > 0)) {
          countOtherProduct++;
        }

        // 3. Purchase Intent
        const hasWonOrActiveDeal = deals.some(d => d.status === 'won' || d.status === 'active');
        const hasLostDeal = deals.some(d => d.status === 'lost' || isDealCanceled(d));
        const hasPhone = /\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}/.test(combinedText) || /\b\d{9}\b/.test(combinedText);
        const hasDeliveryAddress = /manzil|lokatsiya|lakatsiya|adress|address|uyga|nestone|shahar|rayon|etkaz|dostavka|доставка|адрес|уйимга/i.test(combinedText);
        const hasBuyKeywords = /olaman|olmoqchiman|zakaz|buyurtma|kuryer|sotib ol|оламан|буюртма|заказ|олмокчиман/i.test(combinedText);
        const hasPriceInquiry = /narx|narxi|qancha|necha|pul|bahosi|неч пул|нечи пул|нечпул|қанча|баҳоси|нархи|нарх/i.test(combinedText);

        if (hasWonOrActiveDeal || hasPhone || hasDeliveryAddress || hasBuyKeywords) {
          purchaseCount++;
        } else if (hasLostDeal || hasPriceInquiry) {
          inquiryCount++;
        } else {
          otherCount++;
        }

        // 4. Lost Reasons
        if (hasLostDeal) {
          let lostMatched = false;
          const dealNotesText = deals.map(d => d.notes || '').join(' ').toLowerCase();
          const fullLostText = combinedText + ' ' + dealNotesText;

          if (/qimmat|qmat|dorogo|baland|qimmatroq|arzon|arzonroq|дорого|киммат/i.test(fullLostText)) {
            lostPriceCount++;
            lostMatched = true;
          }
          if (/dostavka|yetkaz|pochta|kuryer|yolkira|yo'lkira|uzoq|доставка/i.test(fullLostText)) {
            lostDeliveryCount++;
            lostMatched = true;
          }
          if (/o'ylab|oylab|maslahat|ertaga|keyinroq|ko'ray|koray|подумаю|подумаем|маслахат/i.test(fullLostText)) {
            lostThinkingCount++;
            lostMatched = true;
          }
          if (/kech javob|kechikdi|kutdim|javob yoz|uyqu|kech yoz|поздно|долго/i.test(fullLostText)) {
            lostLateResponseCount++;
            lostMatched = true;
          }
          if (!lostMatched) {
            lostOtherCount++;
          }
        }

        texts.forEach(t => {
          const trimmed = t.trim();
          if (trimmed.length > 10 && trimmed.length < 100 && sampleOpinions.length < 10) {
            // Skip phone numbers and system/promotional message templates
            if (/\+?998|9[012345789]\s?\d{3}|desco\.premium|murojat uchun|murojaat uchun|murojat/i.test(trimmed)) return;
            if (trimmed.includes('http') || trimmed.includes('www.')) return;

            const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
            if (!sampleOpinions.some(op => op.toLowerCase() === trimmed.toLowerCase())) {
              sampleOpinions.push(capitalized);
            }
          }
        });
      });
    }

    res.json({
      totalMessages,
      incomingMessages,
      linkedClients,
      igSpent,
      igLeads,
      igCpl,
      dailyActiveChats,
      dailyIncomingWriters,
      averageWritersPerDay,
      todayWritersCount,
      paymentPreferences: {
        nasiya: nasiyaCount,
        naqd: naqdCount,
        unspecified: unspecifiedCount
      },
      productInterests: {
        func6: count6Func,
        func3: count3Func,
        oyoq: countOyoq,
        hadiya: countHadiya,
        other: countOtherProduct
      },
      purchaseIntent: {
        purchase: purchaseCount,
        inquiry: inquiryCount,
        other: otherCount
      },
      lostReasons: {
        price: lostPriceCount,
        delivery: lostDeliveryCount,
        thinking: lostThinkingCount,
        lateResponse: lostLateResponseCount,
        other: lostOtherCount
      },
      sampleOpinions
    });
  } catch(e) {
    console.error('Instagram stats error:', e);
    res.json({
      totalMessages: 0,
      incomingMessages: 0,
      linkedClients: 0,
      igSpent: 0,
      igLeads: 0,
      igCpl: 0,
      dailyActiveChats: [],
      paymentPreferences: { nasiya: 0, naqd: 0, unspecified: 0 },
      productInterests: { func6: 0, func3: 0, oyoq: 0, hadiya: 0, other: 0 },
      purchaseIntent: { purchase: 0, inquiry: 0, other: 0 },
      lostReasons: { price: 0, delivery: 0, thinking: 0, lateResponse: 0, other: 0 },
      sampleOpinions: []
    });
  }
});

// ── Zakazlar holati (pipeline stage breakdown) ──
/**
 * "Zakazlar holati" (yetkazib berish) voronkasini topadi — voronka NOMIGA
 * bog'lanmasdan.
 *
 * Ilgari faqat nomida "zakaz" bo'lgan voronka izlanardi. Yangi kompaniya uni
 * boshqacha atasa (masalan "Yetkazish"), hech narsa topilmasdi va "Lead
 * holati" diagrammasi doim BO'SH qolardi.
 *
 * Nomdan ko'ra ishonchli belgi — `isDefault`. Asosiy (default) voronka —
 * sotuv voronkasi; undan tashqari voronka esa yetkazib berish/holat taxtasi.
 * Shuning uchun:
 *   1) asosiy BO'LMAGAN voronkalar orasidan nomi mos kelganlari,
 *   2) ular bo'lmasa — yagona asosiy bo'lmagan voronka,
 *   3) ular ham bo'lmasa — BO'SH ro'yxat.
 *
 * 3-holat ataylab bo'sh: kompaniyada bitta voronka bo'lsa, uning sdelkalari
 * SOTUV sdelkalari. Agar bu yerda asosiy voronkani qaytarsak, KPI'dagi
 * `salesDeals` (yetkazib berish voronkasidan tashqari sdelkalar) bo'shab
 * qolib, "Leadlar" 0 bo'lib ko'rinardi.
 */
// resolveDeliveryPipelines — endi src/utils/deliveryPipelines.js da (Oy
// yopish va Yaxlitlik tekshiruvi bilan bitta qoida).

/**
 * Diagramma uchun: yetkazib berish voronkasi topilmasa, asosiy voronka
 * qaytariladi — "Lead holati" bo'limi hech qachon bo'sh turmasin.
 */
async function resolveStatsPipelines(prisma, tenantId) {
  const dlv = await resolveDeliveryPipelines(prisma, tenantId);
  if (dlv.length) return dlv;
  const asosiy = await prisma.pipeline.findFirst({
    where: { tenantId },
    select: { id: true },
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }]
  });
  return asosiy ? [asosiy] : [];
}

/**
 * "Lead Holati" panelidagi bosqich qatorini ochganda — o'sha
 * bosqichdagi sdelkalar ro'yxati.
 *
 * Ataylab alohida so'rov qilinadi: bosqichlar soni cheklanmagan
 * (mijoz xohlagancha qo'shadi), hammasining sdelkalar ro'yxatini KPI
 * javobiga qo'shish javob hajmini bir necha barobar oshirib yuborardi.
 * Qator ochilganda esa faqat bitta bosqich so'raladi.
 */
router.get('/stage-deals', async (req, res) => {
  try {
    const stageId = Number(req.query.stageId);
    if (!Number.isInteger(stageId) || stageId <= 0) {
      return res.status(400).json({ message: "Bosqich noto'g'ri ko'rsatilgan" });
    }

    // stageId tashqaridan keladi — bosqich shu korxonaga tegishlimi,
    // avval shuni tekshiramiz (aks holda boshqa korxonaning bosqich
    // raqamini yozib, uning sdelkalarini ko'rish mumkin bo'lardi).
    const stage = await prisma.pipelineStage.findFirst({
      where: { id: stageId, tenantId: req.user.tenantId },
      select: { id: true, name: true, color: true, pipelineId: true }
    });
    if (!stage) return res.status(404).json({ message: 'Bosqich topilmadi' });

    // Panel bilan bir xil davr va bir xil ko'rish doirasi: operator
    // faqat o'z sdelkalarini ko'radi.
    const where = buildWhere(req.query.filter, req);
    where.stageId = stageId;
    if (!(req.user && req.user.role === 'admin')) where.managerId = req.userId;

    const LIMIT = 50;
    const [total, rows] = await Promise.all([
      prisma.deal.count({ where }),
      prisma.deal.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: LIMIT,
        select: {
          id: true, title: true, amount: true, paidAmount: true, currency: true, createdAt: true,
          client: { select: { name: true, phone: true, city: true, companyAddress: true } },
          manager: { select: { fullName: true, name: true } }
        }
      }).then(async list => (await fxOf(req)).normalizeDeals(list))
    ]);

    res.json({
      stage,
      total,
      shown: rows.length,
      deals: rows.map(d => ({
        id: d.id,
        title: d.title || 'Sdelka #' + d.id,
        amount: d.amount || 0,
        paidAmount: d.paidAmount || 0,
        debt: Math.max((d.amount || 0) - (d.paidAmount || 0), 0),
        clientName: d.client?.name || 'Mijoz',
        clientPhone: d.client?.phone || '—',
        clientCity: d.client?.city || d.client?.companyAddress || "Manzil ko'rsatilmagan",
        managerName: d.manager?.fullName || d.manager?.name || 'Biriktirilmagan',
        date: d.createdAt ? d.createdAt.toISOString().slice(0, 10) : ''
      }))
    });
  } catch (error) {
    return sendServerError(res, error, "Bosqich sdelkalarini olishda xato");
  }
});

router.get('/pipeline-stats', async (req, res) => {
  try {
    const where = buildWhere(req.query.filter, req);
    if (req.user?.role !== 'admin') where.managerId = req.userId;
    const pls = await resolveStatsPipelines(prisma, req.user.tenantId);
    const stages = await prisma.pipelineStage.findMany({
      where: { pipelineId: { in: pls.map(p => p.id) }, tenantId: req.user.tenantId },
      include: { _count: { select: { deals: { where } } } },
      orderBy: { order: 'asc' }
    });
    res.json(stages.map(s => ({ id: s.id, name: s.name, color: s.color, count: s._count.deals, pipelineId: s.pipelineId })));
  } catch(e) {
    res.json([]);
  }
});

// ── Mijozlar qiziqishi va shikoyatlar ──
router.get('/client-insights', async (req, res) => {
  try {
    const where = buildWhere(req.query.filter, req);
    if (req.user?.role !== 'admin') where.managerId = req.userId;

    const deals = (await fxOf(req)).normalizeDeals(await prisma.deal.findMany({
      where,
      include: { stage: { select: { name: true, kind: true, isWon: true, isLost: true } }, client: { select: { city: true } } }
    }));

    // Bosqich TURI bo'yicha (nom emas): rad etilgan / muzokarada / yutilgan
    const complaints = deals.filter(isLostDeal).length;
    const interested = deals.filter(d => {
      const k = stageKinds.kindOf(d.stage);
      return k === 'negotiation' || k === 'callback';
    }).length;
    const won = deals.filter(isWonDeal).length;

    const total = deals.length;
    const satisfactionRate = total > 0 ? Math.round((won / total) * 100) : 0;
    const complaintRate = total > 0 ? Math.round((complaints / total) * 100) : 0;

    res.json({ total, won, interested, complaints, satisfactionRate, complaintRate });
  } catch (e) {
    return sendServerError(res, e, "Mijoz tahlilini hisoblab bo'lmadi");
  }
});

// ── Excel/CSV eksport ──
router.get('/export-csv', async (req, res) => {
  try {
    // F-15: "Excelga chiqarish" ruxsati UI'da ko'rsatilardi, server esa
    // tekshirmasdi.
    if (!hasPermission(req.user, 'deals.export')) {
      return res.status(403).json({ message: "Bu amalni bajarishga ruxsatingiz yo'q", permission: 'deals.export' });
    }
    const where = buildWhere(req.query.filter, req);
    // Sdelka egalik qoidasi (utils/dealAccess.js) — admin'dan boshqalar
    // faqat o'ziga tegishli/biriktirilmagan/vazifali sdelkalarni oladi.
    const ownership = dealOwnershipWhere(req.user);
    if (ownership) where.AND = [ownership];

    const deals = (await fxOf(req)).normalizeDeals(await prisma.deal.findMany({
      where,
      include: {
        client: { select: { name: true, phone: true, city: true, company: true } },
        manager: { select: { fullName: true, email: true } },
        stage: { select: { name: true, kind: true } }
      },
      orderBy: { createdAt: 'desc' }
    }));

    const headers = ['ID', 'Mahsulot', 'Mijoz', 'Telefon', 'Shahar', 'Kompaniya', 'Menejer', 'Bosqich', 'Summa', 'Tolangan', 'Tan narx', 'Status', 'Sana'];
    // INJ-13: mijoz ismi/mahsulot/shahar webhook'lardan keladi — "=HYPERLINK(...)"
    // kabi qiymat Excel'da formula sifatida bajarilmasin. Formula
    // belgisi bilan boshlangan matnli katakka ' prefiksi qo'yiladi.
    // (Raqamli ustunlar — ID/summa — number turida keladi, ularga tegilmaydi,
    // shuning uchun manfiy summa buzilmaydi.)
    const escape = (v) => {
      let s = String(v == null ? '' : v);
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const rows = deals.map(d => [
      d.id,
      d.productName,
      d.client?.name || '',
      d.client?.phone || '',
      d.client?.city || '',
      d.client?.company || '',
      d.manager?.fullName || d.manager?.email || '',
      d.stage?.name || '',
      d.amount,
      d.paidAmount,
      d.costPrice,
      d.status,
      d.createdAt ? new Date(d.createdAt).toLocaleDateString('uz-UZ') : ''
    ].map(escape).join(','));

    const csv = '﻿' + [headers.join(','), ...rows].join('\r\n'); // BOM for Excel UTF-8
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="selo-crm-${date}.csv"`);
    res.send(csv);
  } catch(e) {
    console.error('CSV Export error:', e);
    res.status(500).json({ message: 'Export xatosi' });
  }
});

// GET /api/dashboard/unread-chats
router.get('/unread-chats', protect, async (req, res) => {
  try {
    // Reset stale Contact unread counts
    await prisma.contact.updateMany({
      where: { tenantId: req.user.tenantId, OR: [{ telegramUnreadCount: { gt: 0 } }, { instagramUnreadCount: { gt: 0 } }] },
      data: { telegramUnreadCount: 0, instagramUnreadCount: 0 }
    }).catch(() => {});

    const [instagram, telegram] = await Promise.all([
      prisma.client.count({
        where: {
          instagramUnreadCount: { gt: 0 },
          NOT: { instagramId: null },
          tenantId: req.user.tenantId
        }
      }).catch(() => 0),
      prisma.client.count({
        where: {
          telegramUnreadCount: { gt: 0 },
          NOT: { telegramId: null },
          tenantId: req.user.tenantId
        }
      }).catch(() => 0)
    ]);

    res.json({
      instagram: instagram || 0,
      telegram: telegram || 0
    });
  } catch (error) {
    res.json({ instagram: 0, telegram: 0 });
  }
});

const { getLiveOperatorPresence } = require('../services/activityService');

// GET /api/dashboard/operator-presence — Operatorlar online vaqt va faollik tahlili (amoCRM / HubSpot Grade)
router.get('/operator-presence', async (req, res) => {
  try {
    // F-24: tenant bo'yicha manbaning o'zida filtrlanadi (activityService)
    const data = await getLiveOperatorPresence(req.user.tenantId);
    res.json(data);
  } catch (err) {
    console.error('Operator presence error:', err);
    sendServerError(res, err);
  }
});

// ── KUNLIK HISOBOT (src/services/dailyReport.js) ──
// Tong/kech bosqichlar, xodimlar faolligi, mijozlar fikri. Faqat admin;
// tarifda modul bo'lmasa 404.
function dailyReportGuard(req, res) {
  if (!edition.hasModule('dailyReport')) { res.status(404).json({ message: 'Topilmadi' }); return false; }
  if (req.user.role !== 'admin') { res.status(403).json({ message: "Kunlik hisobot faqat admin uchun" }); return false; }
  return true;
}

router.get('/daily-report', async (req, res, next) => {
  try {
    if (!dailyReportGuard(req, res)) return;
    const dailyReport = require('../services/dailyReport');
    res.json(await dailyReport.build(req.user.tenantId, { date: req.query.date, pipelineId: req.query.pipelineId }));
  } catch (e) {
    if (e && e.expose) return res.status(e.status || 400).json({ message: e.message });
    next(e);
  }
});

// ── Kunlik hisobot → Telegram (src/services/dailyReportTelegram.js) ──
const tgRoute = (fn) => async (req, res, next) => {
  try {
    if (!dailyReportGuard(req, res)) return;
    res.json(await fn(req, require('../services/dailyReportTelegram')));
  } catch (e) {
    if (e && e.expose) return res.status(e.status || 400).json({ message: e.message });
    next(e);
  }
};
router.get('/daily-report/telegram', tgRoute((req, tg) => tg.getStatus(req.user.tenantId)));
router.patch('/daily-report/telegram', tgRoute((req, tg) => tg.saveSettings(req.user.tenantId, req.body)));
router.post('/daily-report/telegram/chats', tgRoute(async (req, tg) => ({ chats: await tg.findChats(req.user.tenantId) })));
router.post('/daily-report/telegram/send', tgRoute((req, tg) => tg.send(req.user.tenantId, { date: req.body && req.body.date })));

router.get('/daily-report/timeline', async (req, res, next) => {
  try {
    if (!dailyReportGuard(req, res)) return;
    const dailyReport = require('../services/dailyReport');
    res.json(await dailyReport.timeline(req.user.tenantId, { date: req.query.date, userId: req.query.userId }));
  } catch (e) {
    if (e && e.expose) return res.status(e.status || 400).json({ message: e.message });
    next(e);
  }
});

module.exports = router;

