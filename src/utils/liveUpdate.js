/**
 * Jonli (real vaqtdagi) yangilanish signali.
 *
 * Tahlil bo'limidagi raqamlar bir nechta manbadan yig'iladi: sdelkalar,
 * xarajatlar, nasiya to'lovlari, mijoz qarzdorligi, ombor. Ilgari faqat
 * sdelka o'zgarishi WebSocket orqali xabar qilinardi — shuning uchun
 * xarajat qo'shilsa yoki nasiya to'lovi qabul qilinsa, Tahlil sahifasi
 * foydalanuvchi uni qo'lda yangilamaguncha eski raqamlarni ko'rsatib
 * turaverardi.
 *
 * Bu yordamchi shu bo'shliqni yopadi: har qanday moliyaviy o'zgarishdan
 * keyin chaqiriladi va faqat SHU kompaniyaning ochiq sahifalariga signal
 * yuboradi (server.js dagi broadcast tenant bo'yicha filtrlaydi).
 */

/**
 * @param {object} req Express so'rovi (req.app va req.user bo'lishi kerak)
 * @param {string} type Hodisa turi: 'expense_changed' | 'nasiya_payment' |
 *                      'debt_changed' | 'warehouse_changed' | 'salary_changed'
 * @param {object} [extra] Qo'shimcha maydonlar (ixtiyoriy)
 */
function notifyDashboard(req, type, extra) {
  try {
    const broadcast = req.app && req.app.get('broadcast');
    if (!broadcast) return;
    const tenantId = req.user && req.user.tenantId;
    if (!tenantId) return; // tenantsiz signal yuborilmaydi (boshqa kompaniyaga ketmasin)
    broadcast({ type, tenantId, ...(extra || {}) });
  } catch (e) {
    // Jonli yangilanish — qo'shimcha qulaylik; u ishlamasa ham asosiy
    // amal bajarilgan bo'ladi, shuning uchun xato yutiladi.
  }
}

module.exports = { notifyDashboard };
