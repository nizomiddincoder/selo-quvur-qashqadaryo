// ═══════════════════════════════════════════════════════════════════
//  ZAXIRA / TIKLASH UCHUN JADVALLAR RO'YXATI — BITTA MANBA
//
//  scripts/backup_database.js, scripts/restore_database.js va
//  tests/backupRestore.test.js shu ro'yxatni ishlatadi. Ilgari har skriptda
//  o'z ro'yxati bor edi va ular bir-biridan ham, prisma/schema.prisma'dan ham
//  orqada qolgan edi: closedPeriod/dealPayment zaxiralanar, lekin tiklanmas;
//  warehouse, oneCProductMap, sms*, attendanceRecord, exchangeRate,
//  userSessionLog, audit_logs, error_logs umuman yo'q edi (audit O-03).
//
//  Nomlar — Prisma Client delegat nomlari (model nomining birinchi harfi
//  kichik). TARTIB MUHIM: ota-jadval bola-jadvaldan OLDIN turadi — tiklashda
//  shu tartibda yoziladi, tozalashda teskari tartibda o'chiriladi (FK
//  buzilmasligi uchun). Yangi model qo'shilsa shu ro'yxatga ham qo'shing —
//  tests/backupRestore.test.js sxema bilan mosligini tekshiradi.
// ═══════════════════════════════════════════════════════════════════

const BACKUP_TABLES = Object.freeze([
  // Korxona va foydalanuvchilar
  'tenant',
  'user',
  'userActivityLog',
  // Hech kimga bog'lanmagan jurnallar / ma'lumotnomalar
  'errorLog',
  'auditLogRaw',
  'exchangeRate',
  'closedPeriod',          // Deal/Task/Expense.closedPeriodId bunga ishora qiladi (FK'siz)
  // CRM yadrosi
  'company',
  'client',
  'contact',
  'pipeline',
  'pipelineStage',
  'deal',
  'dealPayment',
  'deliveryLog',
  'activityLog',
  'expense',
  // Vazifalar (Trello)
  'taskBoard',
  'taskColumn',
  'taskLabel',
  'task',
  'taskChecklistItem',
  'taskComment',
  'taskAttachment',
  'taskActivity',
  // Sozlamalar va integratsiyalar
  'companySettings',
  'instagramMessage',
  'telegramMessage',
  'installment',
  // Ombor va mahsulotlar
  'productCatalog',
  'shopir',
  'ishonchFilial',
  'warehouse',
  'warehouseStock',
  'oneCProductMap',
  'warehouseLog',
  'stockCount',
  // Marketing, oylik, rejalar
  'marketingLog',
  'managerSalary',
  'managerFine',
  'plan',
  // Tarix va faollik
  'dealStageHistory',
  'callLog',
  'pushSubscription',
  // HR / davomat
  'userSessionLog',
  'attendanceRecord',
  // SMS rassilka
  'smsCampaign',
  'smsMessage',
  // QUVUR: ishlab chiqarish, ombor, tannarx (client va deal'dan keyin — pipeClientPrice/pipeSaleLine ularga bog'langan)
  'pipeProduct',
  'pipeRecipe',
  'pipeRecipeLine',
  'pipeSupplier',
  'pipeReceipt',
  'pipeProductionOrder',
  'pipeProductionItem',
  'pipeStockMove',
  'pipeClientPrice',
  'pipeSaleLine',
  'pipeNotifyRecipient',
  'pipeExpenseCategory',
  'pipeSetting'
]);

// Bu uch jadvalda oddiy findMany() faqat OCHIQ davrni qaytaradi
// (src/config/database.js) — zaxirada yopilgan oylar (Tarix) ham bo'lishi
// kerak, shuning uchun ularga { where: { ...prisma.ALL_PERIODS } } beriladi.
const PERIOD_TABLES = Object.freeze(new Set(['deal', 'task', 'expense']));

// Sxemada bor, lekin zaxiraga ATAYLAB kiritilmagan modellar (sababi bilan).
// tests/backupRestore.test.js: schema.prisma dagi har model yo BACKUP_TABLES,
// yo shu ro'yxatda bo'lishi shart.
const EXCLUDED_MODELS = Object.freeze({
  // connect-pg-simple login sessiyalari: vaqtinchalik; tiklansa eski (ehtimol
  // o'g'irlangan) sessiyalar qayta tirilardi. Foydalanuvchi qayta kiradi.
  session: 'vaqtinchalik login sessiyalari — tiklanmaydi'
});

/** Prisma model nomi → Client delegat nomi ("OneCProductMap" → "oneCProductMap"). */
function delegateName(modelName) {
  return modelName.charAt(0).toLowerCase() + modelName.slice(1);
}

module.exports = { BACKUP_TABLES, PERIOD_TABLES, EXCLUDED_MODELS, delegateName };
