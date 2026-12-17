/**
 * Sdelkaga yozuv darajasidagi kirish qoidasi — YAGONA MANBA.
 *
 * Qoida: admin hamma sdelkani ko'radi. "Barcha xodimlarning sdelkalarini
 * ko'rish" (deals.view_all) ruxsati berilgan xodim ham. Qolgan manager va
 * operator — o'ziniki (managerId/ownerId), hali hech kimga biriktirilmagan
 * (managerId = null) yoki unga vazifa biriktirilgan sdelka bilan ishlaydi.
 *
 * deals.view_all faqat ANIQ berilganda ishlaydi (cheklovsiz menejerga ham
 * avtomatik berilmaydi) — mavjud xodimlarning ko'rish doirasi o'zgarmasin.
 *
 * Ilgari bu qoida faqat deals.js ichida yashardi va sdelkaning ichki
 * resurslari (activity, installments, ai-insights...), vazifalar,
 * qidiruv va AI chat uni chetlab o'tardi (IDOR). Endi hammasi shu
 * yerdan foydalanadi.
 */
const prisma = require('../config/database');
const { parseAccess } = require('../middleware/auth');

/** Xodim barcha sdelkalarni ko'radimi (admin yoki deals.view_all ruxsati). */
function canViewAllDeals(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return parseAccess(user).actions.includes('deals.view_all');
}

/**
 * @param deal  { managerId, ownerId, tasks? }
 * @param userId, role  — eski chaqiruvlar bilan moslik uchun
 * @param user  — to'liq xodim (allowedSections bilan); berilsa view_all hisobga olinadi
 */
function canAccessDeal(deal, userId, role, user) {
  if (!deal) return false;
  if (role === 'admin') return true;
  if (user && canViewAllDeals(user)) return true;
  if (deal.managerId === null || deal.managerId === undefined) return true;
  if (deal.managerId === userId) return true;
  if (deal.ownerId === userId) return true;
  if (Array.isArray(deal.tasks) && deal.tasks.some(t => t.assignedToId === userId)) return true;
  return false;
}

/** Prisma `where` sharti — ro'yxat so'rovlari uchun (AND ichiga qo'shiladi). */
function dealOwnershipWhere(user) {
  if (!user || canViewAllDeals(user)) return null;
  const uid = user.id;
  return {
    OR: [
      { managerId: null },
      { managerId: uid },
      { ownerId: uid },
      { tasks: { some: { assignedToId: uid } } }
    ]
  };
}

/**
 * Sdelkani tenant + egalik bo'yicha yuklaydi. Topilmasa YOKI ruxsat
 * bo'lmasa null qaytaradi (chaqiruvchi 404 qaytaradi — mavjudligi ham
 * oshkor qilinmasin).
 */
async function loadAccessibleDeal(dealId, user, extraSelect) {
  const id = Number(dealId);
  if (!Number.isInteger(id) || id <= 0 || !user) return null;
  const deal = await prisma.deal.findFirst({
    where: { id, tenantId: user.tenantId },
    select: {
      id: true, tenantId: true, managerId: true, ownerId: true, stageId: true,
      tasks: { select: { assignedToId: true } },
      ...(extraSelect || {})
    }
  });
  return canAccessDeal(deal, user.id, user.role, user) ? deal : null;
}

module.exports = { canAccessDeal, canViewAllDeals, dealOwnershipWhere, loadAccessibleDeal };
