/**
 * LID SIGNALLARI — "qanchadan beri javobsiz" taymeri va "Ko'tarmadi" hisoblagichi.
 * ═══════════════════════════════════════════════════════════════
 * Bosqich QAYSI yo'l bilan o'zgarmasin (kanban, kartochka, ommaviy amal,
 * vazifa orqali, Tarixdan qaytarish) — hammasi shu yerdagi
 * applyStageChange() ni chaqiradi, natija bir xil.
 *
 * "KO'TARMADI" (bosqich kind = 'no_answer', src/config/stageKinds.js):
 *   • kirish  → noAnswerTotal +1, noAnswerStreak +1, lastNoAnswerAt = hozir;
 *     sanash ATOMIK: `noAnswerActive = false` sharti bilan updateMany —
 *     ikki marta bosish yoki parallel so'rov ikki marta sanamaydi;
 *   • har urinishda keyingi qo'ng'iroq (sana + vaqt) MAJBURIY — vazifa
 *     shu tranzaksiyada yaratiladi, oldingi ochiq qo'ng'iroq vazifasi
 *     "Ko'tarmadi" natijasi bilan yopiladi;
 *   • gaplashilgan bosqichga o'tish ("Ko'tarmadi" va "Yangi"dan boshqa
 *     istalgan bosqich) → ketma-ket son 0, jami qoladi;
 *   • ketma-ket son limitga yetsa → operator (mas'ul) va rahbarlarga
 *     bildirishnoma, kartochkada "Otkazga o'tkazish" taklifi. Avtomatik
 *     otkaz QILINMAYDI.
 *
 * BIRINCHI JAVOB (firstResponseAt): lid kelgandan keyin birinchi bosqich
 * o'zgarishi, chiquvchi qo'ng'iroq (yoki gaplashilgan kiruvchi), xabar
 * yoki SMS. Bir marta yoziladi (`firstResponseAt: null` sharti), shundan
 * keyin kartochka taymeri to'xtaydi va bu qiymat "javob vaqti" bo'ladi.
 *
 * Modul: 'dealSignals' (src/config/edition.js) — faqat 'selo'.
 */
const prisma = require('../config/database');
const edition = require('../config/edition');
const stageKinds = require('../config/stageKinds');
const signalsConfig = require('../config/dealSignals');

const TZ_OFFSET_MIN = 5 * 60; // Asia/Tashkent, UTC+5 (yozgi vaqt yo'q)

class SignalError extends Error {
  constructor(message, extra) { super(message); this.status = 400; Object.assign(this, extra || {}); }
}

function enabled() { return edition.hasModule('dealSignals'); }

const isNoAnswer = (stage) => !!stage && stageKinds.kindOf(stage) === 'no_answer';
// Gaplashilgan deb hisoblanadi: "Ko'tarmadi" va "Yangi"dan boshqa har qanday bosqich
const isTalkStage = (stage) => {
  if (!stage) return false;
  const k = stageKinds.kindOf(stage);
  return k !== 'no_answer' && k !== 'new';
};

async function getConfig(tenantId, db = prisma) {
  const s = await db.companySettings.findFirst({ where: { tenantId }, select: { dealSignalsConfig: true } }).catch(() => null);
  return signalsConfig.oqi(s && s.dealSignalsConfig);
}

/** Toshkent vaqti bo'yicha "YYYY-MM-DD" + "HH:MM" → UTC Date. */
function tashkentToDate(date, time) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
  if (!m || !t) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +t[1], +t[2]) - TZ_OFFSET_MIN * 60000;
  const d = new Date(ms);
  // 2026-02-31 kabi sanalar Date ichida "siljiydi" — tekshiramiz
  const back = new Date(ms + TZ_OFFSET_MIN * 60000);
  if (back.getUTCDate() !== +m[3] || back.getUTCMonth() !== +m[2] - 1) return null;
  return d;
}

/**
 * Keyingi qo'ng'iroq (majburiy) — tekshiradi. Noto'g'ri bo'lsa SignalError
 * (`needNextCall: true` — brauzer sana/vaqt oynasini ochadi).
 * @returns {{at: Date, date: string, time: string, note: string|null}}
 */
function parseNextCall(nextCall, now = new Date()) {
  const nc = nextCall && typeof nextCall === 'object' ? nextCall : {};
  if (!nc.date || !nc.time) {
    throw new SignalError("\"Ko'tarmadi\" bosqichiga o'tkazishda keyingi qo'ng'iroq sanasi va vaqtini kiriting", { needNextCall: true });
  }
  const at = tashkentToDate(nc.date, nc.time);
  if (!at) throw new SignalError("Keyingi qo'ng'iroq sanasi yoki vaqti noto'g'ri", { needNextCall: true });
  // 5 daqiqa bag'rikenglik: forma ochilgan paytdagi "hozir" sekundlar o'tib eskirsa ham
  if (at.getTime() < now.getTime() - 5 * 60000) {
    throw new SignalError("Keyingi qo'ng'iroq vaqti o'tib ketgan — kelajakdagi vaqtni tanlang", { needNextCall: true });
  }
  if (at.getTime() - now.getTime() > 366 * 24 * 3600 * 1000) {
    throw new SignalError("Keyingi qo'ng'iroq bir yildan uzoq bo'lishi mumkin emas", { needNextCall: true });
  }
  const note = typeof nc.note === 'string' && nc.note.trim() ? nc.note.trim().replace(/[<>]/g, '').slice(0, 500) : null;
  return { at, date: nc.date, time: nc.time, note };
}

/** Bosqich o'zgarishi "Ko'tarmadi"ga kirishmi (keyingi qo'ng'iroq talab qilinadimi)? */
function needsNextCall(fromStage, toStage) {
  return enabled() && isNoAnswer(toStage) && !(fromStage && fromStage.id === toStage.id);
}

function fmtTashkent(d) {
  const x = new Date(new Date(d).getTime() + TZ_OFFSET_MIN * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(x.getUTCDate())}.${p(x.getUTCMonth() + 1)}.${x.getUTCFullYear()} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}`;
}

/**
 * Bosqich o'zgargandan keyin (shu tranzaksiya ichida) chaqiriladi.
 * @param {object} tx           prisma yoki tranzaksiya klienti
 * @param {object} p
 * @param {number} p.tenantId
 * @param {number} p.dealId
 * @param {object|null} p.fromStage   eski bosqich ({id,name,kind})
 * @param {object|null} p.toStage     yangi bosqich
 * @param {number} [p.userId]
 * @param {object} [p.nextCall]       parseNextCall() natijasi (Ko'tarmadi uchun)
 * @param {boolean} [p.createTask=true] false — vazifani chaqiruvchi o'zi yaratgan
 * @param {string}  [p.title]         vazifa nomi uchun sdelka nomi
 * @param {number}  [p.clientId]
 * @returns {Promise<{counted:boolean,total:number,streak:number,limit:number,limitReached:boolean,reset:boolean}>}
 */
async function applyStageChange(tx, p) {
  const out = { counted: false, total: 0, streak: 0, limit: 0, limitReached: false, reset: false };
  if (!enabled()) return out;
  const { tenantId, dealId, fromStage, toStage, userId } = p;
  if (!toStage || (fromStage && fromStage.id === toStage.id)) return out;
  const now = new Date();

  // Birinchi javob — birinchi bosqich o'zgarishi
  await tx.deal.updateMany({ where: { id: dealId, tenantId, firstResponseAt: null }, data: { firstResponseAt: now, firstResponseVia: 'stage' } });

  const cfg = await getConfig(tenantId, tx);
  out.limit = cfg.noAnswer.limit;

  if (isNoAnswer(toStage)) {
    // ATOMIK: faqat "hali Ko'tarmadi'da emas" bo'lsa sanaladi
    const r = await tx.deal.updateMany({
      where: { id: dealId, tenantId, noAnswerActive: false },
      data: { noAnswerActive: true, noAnswerTotal: { increment: 1 }, noAnswerStreak: { increment: 1 }, lastNoAnswerAt: now }
    });
    const d = await tx.deal.findUnique({ where: { id: dealId }, select: { noAnswerTotal: true, noAnswerStreak: true, productName: true, clientId: true, managerId: true } });
    out.total = d.noAnswerTotal;
    out.streak = d.noAnswerStreak;
    if (!r.count) return out; // allaqachon sanalgan (takroriy so'rov)
    out.counted = true;
    out.limitReached = out.streak >= out.limit;

    if (p.createTask !== false && p.nextCall) {
      // Oldingi ochiq qo'ng'iroq vazifasi — urinish bo'ldi, natija: ko'tarmadi
      await tx.task.updateMany({
        where: { tenantId, dealId, completed: false, actionType: 'Qayta aloqa' },
        data: { completed: true, status: 'completed', completedAt: now, result: `Ko'tarmadi (${out.streak}-urinish)` }
      });
      await tx.task.create({
        data: {
          tenantId,
          title: `${d.productName || p.title || 'Sdelka'} — qayta qo'ng'iroq (${out.streak + 1}-urinish)`,
          description: p.nextCall.note || `Telefon ko'tarilmadi (${out.streak}/${out.limit}). Qayta qo'ng'iroq qilish.`,
          dueDate: p.nextCall.at,
          dueTime: p.nextCall.time,
          actionType: 'Qayta aloqa',
          dealId,
          clientId: d.clientId || p.clientId || null,
          assignedToId: d.managerId || userId || null
        }
      });
    }

    await tx.activityLog.create({
      data: {
        tenantId, dealId, userId: userId || null, action: 'NO_ANSWER',
        details: `Ko'tarmadi: ${out.streak}/${out.limit} (jami ${out.total}) — ${fmtTashkent(now)}` +
          (p.nextCall ? ` · keyingi qo'ng'iroq: ${p.nextCall.date.split('-').reverse().join('.')} ${p.nextCall.time}` : '') +
          (out.limitReached ? ` · ${out.limit} marta ko'tarmadi — otkazga o'tkazishni ko'rib chiqing` : '')
      }
    });
    return out;
  }

  // "Ko'tarmadi"dan chiqish
  await tx.deal.updateMany({ where: { id: dealId, tenantId, noAnswerActive: true }, data: { noAnswerActive: false } });
  if (isTalkStage(toStage)) {
    const r = await tx.deal.updateMany({ where: { id: dealId, tenantId, noAnswerStreak: { gt: 0 } }, data: { noAnswerStreak: 0 } });
    if (r.count) {
      out.reset = true;
      await tx.activityLog.create({
        data: { tenantId, dealId, userId: userId || null, action: 'NO_ANSWER_RESET', details: `Mijoz bilan gaplashildi ("${toStage.name}") — ketma-ket ko'tarmadi soni 0 ga qaytdi` }
      });
    }
  }
  return out;
}

/**
 * Tranzaksiyadan KEYIN: limitga yetgan bo'lsa — operator va rahbarlarga push.
 * (Ilova ichidagi bildirishnoma /api/notifications da "jonli" hisoblanadi.)
 */
async function afterCommit({ tenantId, dealId, result }) {
  if (!result || !result.counted || !result.limitReached) return;
  try {
    const d = await prisma.deal.findUnique({ where: { id: dealId }, select: { productName: true, managerId: true, client: { select: { name: true } } } });
    const { sendPushToRole, sendPushToUser } = require('./pushService');
    const payload = {
      title: `📵 ${result.streak} marta ko'tarmadi`,
      body: `${d?.client?.name || d?.productName || 'Mijoz'} — otkazga o'tkazishni ko'rib chiqing`,
      url: `/deals?openDealId=${dealId}`
    };
    if (d && d.managerId) sendPushToUser(d.managerId, payload).catch(() => {});
    sendPushToRole('admin', payload, tenantId).catch(() => {});
  } catch (_) { /* bildirishnoma ixtiyoriy */ }
}

/**
 * Operator mijozga javob berdi (qo'ng'iroq / xabar / SMS) — shu mijozning
 * hali javob olmagan ochiq lidlarida taymer to'xtaydi. Bir marta yoziladi.
 */
async function markFirstResponse({ tenantId, dealId, clientId, via }) {
  if (!enabled() || (!dealId && !clientId)) return 0;
  try {
    const now = new Date();
    const r = await prisma.deal.updateMany({
      where: {
        tenantId,
        closedPeriodId: null,
        firstResponseAt: null,
        createdAt: { lte: now },
        status: { notIn: ['won', 'lost'] },
        ...(dealId ? { id: dealId } : { clientId })
      },
      data: { firstResponseAt: now, firstResponseVia: via || 'message' }
    });
    return r.count;
  } catch (e) {
    console.warn('[Lid signallari] birinchi javobni yozib bo\'lmadi:', e.message);
    return 0;
  }
}

/**
 * Eski lidlar: hisoblagich va birinchi javob vaqtini bosqichlar tarixidan
 * (DealStageHistory) bir marta tiklash. Kompaniya bo'yicha bir marta
 * (CompanySettings.dealSignalsBackfilledAt). Mavjud (jonli) qiymatlar
 * bosib yozilmaydi: faqat hech qachon sanalmagan sdelkalar to'ldiriladi.
 */
async function backfillTenant(tenantId) {
  const settings = await prisma.companySettings.findFirst({ where: { tenantId }, select: { id: true, dealSignalsBackfilledAt: true } });
  if (settings && settings.dealSignalsBackfilledAt) return { skipped: true };

  const stages = await prisma.pipelineStage.findMany({ where: { tenantId }, select: { id: true, name: true, kind: true } });
  const byId = new Map(stages.map(s => [s.id, s]));
  const deals = await prisma.deal.findMany({
    where: { tenantId, ...prisma.ALL_PERIODS, noAnswerTotal: 0, firstResponseAt: null },
    select: { id: true, stageId: true, createdAt: true }
  });
  let updated = 0;
  for (const d of deals) {
    const hist = await prisma.dealStageHistory.findMany({ where: { tenantId, dealId: d.id }, orderBy: [{ changedAt: 'asc' }, { id: 'asc' }], select: { fromStageId: true, toStageId: true, changedAt: true } });
    let total = 0, streak = 0, last = null, first = null, prev = null;
    for (const h of hist) {
      const from = h.fromStageId ? byId.get(h.fromStageId) : prev;
      const to = byId.get(h.toStageId);
      if (h.fromStageId && !first) first = h.changedAt; // birinchi haqiqiy o'zgarish
      if (to && (!from || from.id !== to.id)) {
        if (isNoAnswer(to)) { total++; streak++; last = h.changedAt; }
        else if (isTalkStage(to)) streak = 0;
      }
      prev = to || prev;
    }
    const cur = d.stageId ? byId.get(d.stageId) : null;
    const data = {};
    if (total) Object.assign(data, { noAnswerTotal: total, noAnswerStreak: streak, lastNoAnswerAt: last });
    if (isNoAnswer(cur)) data.noAnswerActive = true;
    if (first) Object.assign(data, { firstResponseAt: first, firstResponseVia: 'stage' });
    if (Object.keys(data).length) {
      await prisma.deal.updateMany({ where: { id: d.id, tenantId, noAnswerTotal: 0 }, data });
      updated++;
    }
  }
  await prisma.companySettings.upsert({ where: { tenantId }, update: { dealSignalsBackfilledAt: new Date() }, create: { tenantId, dealSignalsBackfilledAt: new Date() } });
  return { skipped: false, deals: deals.length, updated };
}

async function backfillAll() {
  if (!enabled()) return;
  const tenants = await prisma.tenant.findMany({ select: { id: true } }).catch(() => []);
  for (const t of tenants) {
    try {
      const r = await backfillTenant(t.id);
      if (!r.skipped && r.updated) console.log(`[Lid signallari] Tenant ${t.id}: ${r.updated}/${r.deals} ta eski lid tarixdan to'ldirildi`);
    } catch (e) {
      console.warn(`[Lid signallari] Tenant ${t.id} backfill:`, e.message);
    }
  }
}

module.exports = {
  enabled, isNoAnswer, isTalkStage, getConfig, parseNextCall, needsNextCall, tashkentToDate,
  applyStageChange, afterCommit, markFirstResponse, backfillTenant, backfillAll, SignalError, TZ_OFFSET_MIN
};
