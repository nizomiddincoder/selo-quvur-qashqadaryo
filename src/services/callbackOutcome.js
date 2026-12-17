/**
 * QAYTA ALOQA NATIJASI — bitta tugma, to'liq zanjir
 * ═══════════════════════════════════════════════════════════════
 * Operator qo'ng'iroq qilgach "nima bo'ldi?" deb bitta javob beradi:
 *
 *   connected  — gaplashildi: vazifa yopiladi (natija + izoh), birinchi
 *                javob belgilanadi; xohlasa keyingi aloqa sanasi (yangi
 *                vazifa) va/yoki sdelka bosqichi.
 *   no_answer  — ko'tarmadi: vazifa "Ko'tarmadi" natijasi bilan yopiladi,
 *                keyingi urinish vazifasi yaratiladi (sana/vaqt MAJBURIY);
 *                voronkada "Ko'tarmadi" turidagi bosqich bo'lsa va ruxsat
 *                bo'lsa sdelka o'sha bosqichga o'tadi (lid signallari
 *                hisoblagichi shu orqali ishlaydi — dealStage/dealSignals).
 *   refused    — mijoz rad etdi: vazifa yopiladi, voronkadagi "Otkaz" turidagi
 *                bosqichga o'tkaziladi (sabab bilan), ruxsat bo'lsa.
 *   reschedule — keyinga surish: shu vazifaning sanasi/vaqti o'zgaradi.
 *
 * Bosqich o'zgarishi FAQAT dealStage.applyStageTransition orqali
 * (status/closedAt/ombor/tarix/signallar bir joyda). Bosqich turi —
 * stageKinds.kindOf (nom evristikasi bu yerda yozilmaydi).
 *
 * Ruxsat: bosqich o'zgartirish uchun deals.change_stage kerak; bo'lmasa
 * bosqich o'zgarmaydi, lekin vazifa qismi bajariladi va javobda ogohlantirish
 * qaytadi (operator ishi to'xtab qolmasin).
 */
const prisma = require('../config/database');
const dealStage = require('./dealStage');
const dealSignals = require('./dealSignals');
const stageKinds = require('../config/stageKinds');
const { hasPermission } = require('../middleware/auth');

const OUTCOMES = ['connected', 'no_answer', 'refused', 'reschedule'];
const RESULT_LABEL = { connected: 'Gaplashildi', no_answer: "Ko'tarmadi", refused: 'Mijoz rad etdi', reschedule: 'Keyinga surildi' };

class OutcomeError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

/** "YYYY-MM-DD" + "HH:MM" (Toshkent) → Date; noto'g'ri bo'lsa null. */
function parseWhen(date, time) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
  const t = /^(\d{2}):(\d{2})$/.exec(String(time || '').trim());
  if (!m || !t) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${t[1]}:${t[2]}:00+05:00`);
  return isNaN(d.getTime()) ? null : d;
}

function cleanText(v, max) {
  return (typeof v === 'string' && v.trim()) ? v.trim().replace(/[<>]/g, '').slice(0, max) : null;
}

function fmt(d) {
  const x = new Date(new Date(d).getTime() + 5 * 60 * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(x.getUTCDate())}.${p(x.getUTCMonth() + 1)}.${x.getUTCFullYear()} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}`;
}

/** Voronkadagi birinchi mos turdagi bosqich (kind bo'yicha, tartib bo'yicha). */
async function stageOfKind(tx, tenantId, pipelineId, kind) {
  if (!pipelineId) return null;
  const stages = await tx.pipelineStage.findMany({ where: { tenantId, pipelineId }, orderBy: { order: 'asc' } });
  return stages.find(s => stageKinds.kindOf(s) === kind) || null;
}

/**
 * @param {object} p
 * @param {number} p.tenantId
 * @param {object} p.user        — req.user (ruxsatlar uchun)
 * @param {number} p.userId
 * @param {object} p.task        — taskWhere bilan topilgan vazifa
 * @param {string} p.outcome     — OUTCOMES dan biri
 * @param {string} [p.note]
 * @param {{date:string,time:string}} [p.next] — keyingi aloqa
 * @param {number} [p.stageId]   — connected: qo'lda tanlangan bosqich
 * @param {string} [p.reason]    — refused: sabab
 * @returns {Promise<{task:object, nextTask:object|null, deal:object|null, stageMoved:boolean, warning:string|null, signal:object|null}>}
 */
async function applyOutcome(p) {
  const { tenantId, user, userId, task } = p;
  const outcome = String(p.outcome || '');
  if (!OUTCOMES.includes(outcome)) throw new OutcomeError("Natija turi noto'g'ri");
  if (!task) throw new OutcomeError('Vazifa topilmadi', 404);
  if (task.completed && outcome !== 'reschedule') throw new OutcomeError('Bu vazifa allaqachon yopilgan', 409);

  const note = cleanText(p.note, 500);
  const reason = cleanText(p.reason, 300);
  const nextAt = p.next ? parseWhen(p.next.date, p.next.time) : null;
  const now = new Date();

  if (p.next && !nextAt) throw new OutcomeError("Keyingi aloqa sanasi yoki vaqti noto'g'ri");
  if (nextAt && nextAt.getTime() < now.getTime() - 5 * 60000) throw new OutcomeError("Keyingi aloqa vaqti o'tib ketgan — kelajakdagi vaqtni tanlang");
  if (outcome === 'no_answer' && !nextAt) throw new OutcomeError("Ko'tarmadi — keyingi urinish sanasi va vaqtini tanlang", 400, { needNext: true });
  if (outcome === 'reschedule' && !nextAt) throw new OutcomeError('Yangi sana va vaqtni tanlang', 400, { needNext: true });

  const canChangeStage = hasPermission(user, 'deals.change_stage');
  const userName = (user && user.fullName) || null;

  const out = await prisma.$transaction(async (tx) => {
    let warning = null, stageMoved = false, signal = null, nextTask = null, deal = null;

    // ── Keyinga surish: faqat sana/vaqt ──
    if (outcome === 'reschedule') {
      const updated = await tx.task.update({
        where: { id: task.id },
        data: {
          dueDate: nextAt, dueTime: p.next.time, completed: false, status: 'todo', completedAt: null,
          ...(note ? { description: task.description ? `${task.description}\n[${fmt(now)}] Keyinga surildi: ${note}` : `Keyinga surildi: ${note}` } : {})
        }
      });
      await tx.activityLog.create({
        data: { tenantId, dealId: task.dealId || null, userId: userId || null, action: 'Qayta aloqa surildi', details: `"${task.title}" → ${fmt(nextAt)}${note ? ' (' + note + ')' : ''}` }
      });
      return { task: updated, nextTask: null, deal: null, stageMoved: false, warning: null, signal: null };
    }

    // ── Vazifa yopiladi ──
    const resultText = `${RESULT_LABEL[outcome]}${note ? ': ' + note : ''}${outcome === 'refused' && reason ? ' — ' + reason : ''}`.slice(0, 500);
    const done = await tx.task.update({
      where: { id: task.id },
      data: { completed: true, status: 'completed', completedAt: now, result: resultText }
    });

    const dealRow = task.dealId ? await tx.deal.findFirst({ where: { id: task.dealId, tenantId }, include: { stage: true } }) : null;
    const dealClosed = !!(dealRow && (dealRow.status === 'won' || dealRow.status === 'lost'));

    // ── Bosqich: qaysi? ──
    let toStage = null;
    if (dealRow && !dealClosed) {
      if (outcome === 'connected' && p.stageId) {
        toStage = await tx.pipelineStage.findFirst({ where: { id: Number(p.stageId), tenantId } });
        if (!toStage) throw new OutcomeError('Tanlangan bosqich topilmadi', 404);
      } else if (outcome === 'no_answer') {
        toStage = await stageOfKind(tx, tenantId, dealRow.pipelineId, 'no_answer');
      } else if (outcome === 'refused') {
        toStage = await stageOfKind(tx, tenantId, dealRow.pipelineId, 'lost');
      }
      if (toStage && toStage.id === dealRow.stageId) toStage = null; // allaqachon shu bosqichda
    }

    if (toStage && !canChangeStage) {
      warning = "Bosqichni o'zgartirishga ruxsatingiz yo'q — vazifa yopildi, sdelka bosqichi o'zgarmadi";
      toStage = null;
    }

    // ── Bosqich o'tishi: dealStage (ombor/tarix/signallar); "Ko'tarmadi"da
    //    keyingi qo'ng'iroq vazifasini dealSignals/dealStage o'zi yaratadi ──
    if (toStage) {
      const noAnswer = outcome === 'no_answer';
      const r = await dealStage.applyStageTransition(tx, {
        tenantId, dealId: dealRow.id, fromStage: dealRow.stage, toStage,
        userId, userName, source: 'task', excludeTaskId: task.id,
        reason: outcome === 'refused' ? (reason || 'Mijoz rad etdi') : undefined,
        nextCall: noAnswer ? { date: p.next.date, time: p.next.time, note } : undefined,
        createTask: noAnswer,
        taskDueDate: noAnswer ? nextAt : undefined,
        taskDueTime: noAnswer ? p.next.time : undefined
      });
      deal = r.deal; signal = r.signal; stageMoved = true;
      if (noAnswer) {
        nextTask = await tx.task.findFirst({ where: { tenantId, dealId: dealRow.id, completed: false, id: { not: task.id } }, orderBy: { id: 'desc' } });
      }
    }

    // ── Keyingi aloqa vazifasi (bosqich orqali yaratilmagan bo'lsa) ──
    if (nextAt && !nextTask && outcome !== 'refused') {
      const productName = dealRow ? dealRow.productName : null;
      nextTask = await tx.task.create({
        data: {
          tenantId,
          title: `${productName || task.title} — ${outcome === 'no_answer' ? 'qayta urinish' : 'keyingi aloqa'}`,
          description: note || (outcome === 'no_answer' ? "Telefon ko'tarmadi. Qayta aloqaga chiqish." : 'Gaplashildi, keyingi aloqa kelishildi.'),
          dueDate: nextAt, dueTime: p.next.time,
          actionType: 'Qayta aloqa',
          priority: task.priority || 'medium',
          dealId: task.dealId || null,
          clientId: task.clientId || (dealRow ? dealRow.clientId : null),
          assignedToId: task.assignedToId || userId || null,
          createdById: userId || null
        }
      });
    }

    // ── Gaplashildi: birinchi javob (lid signallari) ──
    if (outcome === 'connected' && dealRow) {
      await tx.deal.updateMany({
        where: { id: dealRow.id, tenantId, firstResponseAt: null },
        data: { firstResponseAt: now, firstResponseVia: 'call' }
      });
    }

    await tx.activityLog.create({
      data: {
        tenantId, dealId: task.dealId || null, userId: userId || null,
        action: 'Qayta aloqa natijasi',
        details: `${resultText}${nextAt ? ' · keyingi aloqa: ' + fmt(nextAt) : ''}${stageMoved && toStage ? ' · bosqich: ' + toStage.name : ''}`
      }
    });

    if (dealRow) deal = await tx.deal.findFirst({ where: { id: dealRow.id, tenantId } }); // yakuniy holat (firstResponseAt bilan)
    return { task: done, nextTask, deal, stageMoved, warning, signal };
  }, { timeout: 20000, maxWait: 10000 });

  // Lid signallari — tranzaksiyadan keyingi ishlar (bildirishnoma va b.)
  if (out.signal && task.dealId) {
    dealSignals.afterCommit({ tenantId, dealId: task.dealId, result: out.signal }).catch(() => {});
  }
  return out;
}

module.exports = { applyOutcome, OutcomeError, OUTCOMES, RESULT_LABEL, parseWhen };
