const runTelephonyTests = require('./telephony.test');
const runSaaSTests = require('./saas.test');
const runActivityTests = require('./activity.test');
const runIntegrationTests = require('./integration.test');
const runNasiyaPaymentTests = require('./nasiyaPayment.test');
const runDatabaseHealTests = require('./databaseHeal.test');
const runAccessControlTests = require('./accessControl.test');
const runSsrfTests = require('./ssrf.test');
const runAccessControl2Tests = require('./accessControl2.test');
const runAttendanceTests = require('./attendance.test');
const runSmsTests = require('./sms.test');
const runTelegramMtprotoTests = require('./telegramMtproto.test');
const runPeriodCloseTests = require('./periodClose.test');
const runDealPaymentsTests = require('./dealPayments.test');
const runDealTariffTests = require('./dealTariff.test');
const runCurrencyTests = require('./currency.test');
const runLeadDedupeTests = require('./leadDedupe.test');
const runDealSignalsTests = require('./dealSignals.test');
const runLeadSignalsUiTests = require('./leadSignalsUi.test');
const runBackupRestoreTests = require('./backupRestore.test');
const runSaasRegistrationTests = require('./saas-registration.test');
const runSiteFormTests = require('./siteForm.test');
const runDealFormLayoutTests = require('./dealFormLayout.test');
const runDailyReportTests = require('./dailyReport.test');
const runDealViewAllTests = require('./dealViewAll.test');
const runOperatorPresenceRealTests = require('./operatorPresenceReal.test');
const runDailyReportTelegramTests = require('./dailyReportTelegram.test');
const runOperatorDailyTests = require('./operatorDaily.test');
const runWarehouseModeTests = require('./warehouseMode.test');

async function main() {
  console.log('🚀 RUNNING ALL AUTOMATED TEST SUITES FOR SELO CRM\n');
  try {
    // BO'SH bazada ham ishlasin: server boot'idagi bootstrap (tenant 1, admin,
    // voronka, doska) — ba'zi to'plamlar (integration, nasiyaPayment) serverni
    // ishga tushirmasdan tenant 1 ga yozadi. Mavjud bazada idempotent.
    await require('../src/startup/initDb').initializeDatabase();
    if (typeof runTelephonyTests === 'function') {
      await runTelephonyTests();
    }
    if (typeof runSaaSTests === 'function') {
      await runSaaSTests();
    }
    if (typeof runActivityTests === 'function') {
      await runActivityTests();
    }
    if (typeof runIntegrationTests === 'function') {
      await runIntegrationTests();
    }
    if (typeof runNasiyaPaymentTests === 'function') {
      await runNasiyaPaymentTests();
    }
    if (typeof runDatabaseHealTests === 'function') {
      await runDatabaseHealTests();
    }
    // Xavfsizlik regressiyasi (IDOR, sirlar, WebSocket, CORS) — docs/audit/FINDINGS.md
    await runAccessControlTests();
    await runSsrfTests();
    await runAccessControl2Tests();
    // Davomat (HR): hisob mantig'i + kirish nazorati; tarifda yo'q bo'lsa 404
    await runAttendanceTests();
    // SMS rassilka (Eskiz, soxta server bilan); tarifda yo'q bo'lsa 404
    await runSmsTests();
    // Telegram shaxsiy profil (MTProto): login kodlari CRM'ga tushmaydi, sessiya shifrlangan
    await runTelegramMtprotoTests();
    // Oy yopish (Tarix): ochiq davr filtri, hisobot, qaytarish/qayta ochish, faqat admin
    await runPeriodCloseTests();
    // Sdelka to'lovlari daftari (1-to'lov, 2-to'lov...) + AI tahlili ism bo'yicha biriktirilmasligi
    await runDealPaymentsTests();
    // Sdelka tarifi (Selo 1/2/3, Individual)
    await runDealTariffTests();
    // Valyuta: Markaziy bank kursi, sdelka valyutasi, hisobotlar asosiy valyutada
    await runCurrencyTests();
    // Lead dublikati: bitta mijoz = bitta kartochka
    await runLeadDedupeTests();
    // Lid signallari: javob taymeri va "Ko'tarmadi" hisoblagichi
    await runDealSignalsTests();
    await runLeadSignalsUiTests();
    // Zaxira ↔ tiklash round-trip (alohida Postgres sxemasida), jadval ro'yxati sxema bilan mos
    await runBackupRestoreTests();
    // SaaS: /register → demo tenant, tenant izolyatsiyasi, tarif tenantdan, sinov tugashi (402)
    await runSaasRegistrationTests();
    // Sayt formasi: saytdagi ariza formasidan lead
    await runSiteFormTests();
    // "Ma'lumot sozlash": sdelka formasi maydonlari tartibi
    await runDealFormLayoutTests();
    // Kunlik hisobot: bosqichlar tong/kech, xodimlar faolligi, mijozlar fikri
    await runDailyReportTests();
    // "Barcha xodimlarning sdelkalarini ko'rish" ruxsati
    await runDealViewAllTests();
    // Xodimlar onlayn ish vaqti — faqat haqiqiy ma'lumot
    await runOperatorPresenceRealTests();
    // Kunlik hisobot → Telegram (soxta Telegram API bilan)
    await runDailyReportTelegramTests();
    // Operatorlar bo'yicha kunlik leadlar (bugun berilgan + ishlangan + kechadan qolgan)
    await runOperatorDailyTests();
    // Ombor rejimi (variant birlashtirish, variantsiz sotuv) va inventarizatsiya
    await runWarehouseModeTests();
    await require('./aiSafety.test')(); // Selo AI: rolga bog'liq snapshot, qidiruv doirasi, tasdiqlanadigan amallar, mijoz xulosasi
    await require('./telegramSend.test')(); // sdelka chati: Telegram yuborish servisi (kanal tartibi, rad etishlar)
    await require('./roleQa.test')(); // rol bo'yicha QA: operator standart ruxsatlari, mijozlar/qidiruv egaligi, ombor qoldig'i, kpis
    await require('./dashboardLayout.test')(); // Tahlil sahifasi: shaxsiy/kompaniya joylashuvi, sanitize, ruxsat
    await require('./export.test')(); // Excel yuklab olish: bo'limlarni tanlash, admin, kompaniyalar ajratilgan; "Boshqa manbalar"
    await require('./integrationsOverview.test')(); // Sozlamalar → Integratsiyalar: tarif, sirlar chiqmaydi, admin, so'rov jurnali
    await require('./cardConfig.test')(); // Sdelka kartochkasi: tashqi karta maydonlari, c_xxxx, faqat admin, kompaniyalar ajratilgan
    await require('./leadFields.test')(); // Lead savollari → sdelka maydonlari: avtomatik maydon, forma o'zgarishi, Meta yo'li, parallel, biriktirish
    await require('./clientSegments.test')(); // Mijozlar bazasi: segmentlar, yopilgan oydagi xarid, yetkazish nusxasi, egalik
    await require('./pipeProduction.test')(); // QUVUR: xomashyo kirimi, retsept, ishlab chiqarish, o'rtacha vaznli tannarx
    await require('./pipeSales.test')(); // QUVUR: savdo (Deal), tannarx/foyda, nasiya grafigi, to'lov, qarzdorlar, bekor qilish
    await require('./pipeSmsBot.test')(); // QUVUR: muddati o'tgan nasiya SMS, dayjest, bot davomati
    console.log('✨ ALL TEST SUITES COMPLETED SUCCESSFULLY! ✨\n');
  } catch (err) {
    console.error('💥 Test suite failed:', err);
    process.exit(1);
  }
}

main();
