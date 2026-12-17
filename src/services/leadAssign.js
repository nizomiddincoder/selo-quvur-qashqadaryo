/**
 * YANGI LEAD AVTOMATIK TAQSIMLASH
 * ═══════════════════════════════════════════════════════════════════
 * Ilgari webhook/telefon orqali kelgan har bir sdelka `managerId = null`
 * bilan yaratilar, faqat adminlarga push ketar, operatorlar esa "kim
 * oladi?" deb kutib turardi (audit I-04). Endi Sozlamalar → Kompaniya →
 * "Lead taqsimlash" rejimiga qarab mas'ul avtomatik tanlanadi:
 *
 *   none        — avvalgidek (biriktirilmaydi);
 *   round_robin — navbat bilan: oxirgi avtomatik biriktirilgan xodimdan
 *                 keyingisi (ActivityLog'dagi "Avtomatik biriktirildi"
 *                 yozuvi bo'yicha, holat bazada — restart buzmaydi);
 *   least_open  — hozir eng kam OCHIQ (yutilmagan/yo'qotilmagan) sdelkasi
 *                 bor xodim.
 *
 * Nomzodlar: shu korxonaning faol, admin bo'lmagan xodimlari (manager,
 * operator). Hech kim bo'lmasa — null (biriktirilmaydi).
 */
const prisma = require('../config/database');

const MODES = ['none', 'round_robin', 'least_open'];
const AUTO_ASSIGN_ACTION = 'Avtomatik biriktirildi';

function normalizeMode(v) {
  const m = String(v || 'none').trim();
  return MODES.includes(m) ? m : 'none';
}

async function candidates(tenantId, db = prisma) {
  return db.user.findMany({
    where: { tenantId, isActive: true, role: { in: ['manager', 'operator'] } },
    select: { id: true },
    orderBy: { id: 'asc' }
  });
}

/**
 * @returns {Promise<number|null>} tanlangan xodim id yoki null
 */
async function pickManager(tenantId, modeOverride, db = prisma) {
  let mode = modeOverride;
  if (!mode) {
    const s = await db.companySettings.findFirst({ where: { tenantId }, select: { leadAssignMode: true } }).catch(() => null);
    mode = normalizeMode(s && s.leadAssignMode);
  }
  if (mode === 'none') return null;

  const users = await candidates(tenantId, db);
  if (!users.length) return null;
  if (users.length === 1) return users[0].id;

  if (mode === 'least_open') {
    const open = await db.deal.groupBy({
      by: ['managerId'],
      where: { tenantId, managerId: { in: users.map(u => u.id) }, status: { notIn: ['won', 'lost'] } },
      _count: { _all: true }
    }).catch(() => []);
    const counts = new Map(open.map(r => [r.managerId, r._count._all]));
    let best = users[0], bestN = Infinity;
    for (const u of users) {
      const n = counts.get(u.id) || 0;
      if (n < bestN) { best = u; bestN = n; }
    }
    return best.id;
  }

  // round_robin: oxirgi avtomatik biriktirishdan keyingi xodim
  const last = await db.activityLog.findFirst({
    where: { tenantId, action: AUTO_ASSIGN_ACTION },
    orderBy: { id: 'desc' },
    select: { userId: true }
  }).catch(() => null);
  const ids = users.map(u => u.id);
  const idx = last && last.userId != null ? ids.indexOf(last.userId) : -1;
  return ids[(idx + 1) % ids.length];
}

/** Jurnal yozuvi — round_robin holati shu yerdan o'qiladi. */
async function logAssignment(db, { tenantId, dealId, userId, via }) {
  await db.activityLog.create({
    data: { tenantId, dealId, userId, action: AUTO_ASSIGN_ACTION, details: `Yangi lead avtomatik biriktirildi (${via || 'lead'})` }
  }).catch(() => {});
}

module.exports = { MODES, normalizeMode, pickManager, logAssignment, AUTO_ASSIGN_ACTION };
