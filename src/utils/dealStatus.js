/**
 * Sdelka holati — YAGONA HAQIQAT MANBASI (single source of truth).
 *
 * Har bir bosqich (PipelineStage) o'zining `isWon` / `isLost` bayrog'iga
 * ega — buni tenant o'zi voronka bosqichini yaratganda/tahrirlaganda
 * belgilaydi (`statusType`: 'open' | 'won' | 'lost', src/routes/pipelines.js).
 * Shu sababli "yutilgan sdelka nima" degan savolga javob bosqich NOMIGA
 * (masalan "100%", "Nasiya Desco") emas, balki shu bayroqqa qarab
 * beriladi — har qanday yangi kompaniya o'zining bosqich nomlarini
 * qo'shsa ham (masalan "Shartnoma imzolandi", "Closed Won"), statistikalar
 * to'g'ri yig'iladi, chunki kompaniya o'sha bosqichni "Yutilgan" deb
 * belgilaydi, tizim esa faqat shu bayroqqa qaraydi.
 *
 * `stage: { select: { isWon: true, isLost: true } }` (yoki shu maydonlarni
 * o'z ichiga olgan `select`) bilan yuklangan sdelka kerak — aks holda
 * `deal.status` ('won'/'lost') ga tayanadi.
 */

/**
 * Sdelka yutilganmi?
 * @param {{status?: string, stage?: {isWon?: boolean}}} deal
 */
function isWonDeal(deal) {
  if (!deal) return false;
  if (deal.status === 'won') return true;
  return deal.stage?.isWon === true;
}

/** Sdelka bekor qilinganmi / yo'qotilganmi? */
function isLostDeal(deal) {
  if (!deal) return false;
  if (deal.status === 'lost') return true;
  return deal.stage?.isLost === true;
}

/**
 * Prisma `where` uchun yutilgan sdelka sharti.
 * DB darajasida filtrlash kerak bo'lganda ishlatiladi (masalan `count()`
 * yoki `aggregate()`). JS tomonda butun ro'yxatni yuklab, keyin
 * isWonDeal() bilan filtrlash mumkin bo'lgan joylarda o'shani ishlating —
 * natija bir xil bo'ladi.
 */
function wonDealWhere() {
  return { OR: [{ status: 'won' }, { stage: { isWon: true } }] };
}

/** Prisma `where` uchun yo'qotilgan sdelka sharti. */
function lostDealWhere() {
  return { OR: [{ status: 'lost' }, { stage: { isLost: true } }] };
}

module.exports = {
  isWonDeal,
  isLostDeal,
  wonDealWhere,
  lostDealWhere
};
