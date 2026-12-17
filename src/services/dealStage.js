/**
 * SDELKA BOSQICH O'TISHI — YAGONA SERVIS
 * ═══════════════════════════════════════════════════════════════════
 * Ilgari "sdelka bosqichdan bosqichga o'tdi" mantig'i 5 ta joyda
 * (Kanban /:id/stage, PATCH /:id, ommaviy /bulk/stage, Vazifalar bo'limi,
 * Excel import) alohida va har xil yozilgan edi:
 *   • ommaviy yo'l won/lost'ni bosqich NOMIDAN ('yutil', '100%', 'rad')
 *     topardi, closedAt'ga tegmasdi;
 *   • import tarix yozmasdi, omborga tegmasdi;
 *   • ombor harakati tranzaksiyadan TASHQARIDA, xato faqat logga —
 *     yutilgan sdelka stockDecremented=false bilan qolardi;
 *   • kamaytirilgan rang bilan qaytarilgan rang farq qilardi (qoldiq
 *     rang bo'yicha doimiy "suzib" ketardi);
 *   • ikki parallel so'rov bitta sdelkani ikki marta ombordan yechardi.
 *
 * Endi HAMMA yo'l shu yerdagi applyStageTransition() ni chaqiradi.
 * Qoidalar:
 *   1) status / closedAt — faqat bosqich BAYROQLARIDAN (isWon/isLost/
 *      statusType, zaxira sifatida kind). Nomga hech qachon qaralmaydi.
 *   2) Tarix (DealStageHistory) har o'tishda yoziladi.
 *   3) Ombor: o'sha tranzaksiya ichida, ATOMIK (stock >= 1 sharti bilan
 *      updateMany; stockDecremented bayrog'i qulf sifatida). Qaytarishda
 *      aynan yechilgan rang (oxirgi 'ship' logidan) ishlatiladi.
 *   4) Vazifalar: yopilganda ochiq vazifalar yopiladi; "qayta aloqa" /
 *      "ko'tarmadi" turidagi bosqichga o'tganda avtomatik qo'ng'iroq
 *      vazifasi yaratiladi (dublikat emas); boshqa bosqichga o'tganda
 *      faqat avtomatik ("Qayta aloqa" turidagi) vazifalar yopiladi —
 *      foydalanuvchi o'zi yozgan vazifalarga tegilmaydi.
 *   5) Lid signallari (dealSignals) shu tranzaksiyada.
 *
 * Xatolar: StockError (zaxira yetmadi), StageError (biznes qoidasi,
 * masalan yetkazib berish narxi kiritilmagan) — chaqiruvchi 400 qaytaradi.
 */
const prisma = require('../config/database');
const stageKinds = require('../config/stageKinds');
const dealSignals = require('./dealSignals');
const { StockError, resolveStockColor } = require('./warehouseStockService');
const { deliveryPipelineIdSet } = require('../utils/deliveryPipelines');

class StageError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.code = 'STAGE_RULE';
    this.status = 400;
    Object.assign(this, extra);
  }
}

/* ─────────────────────────── bosqich ma'nosi ─────────────────────────── */

/** 'won' | 'lost' | 'new' — faqat bayroqlar/kind bo'yicha. */
function statusForStage(stage) {
  if (!stage) return 'new';
  if (stage.isWon === true || stage.statusType === 'won') return 'won';
  if (stage.isLost === true || stage.statusType === 'lost') return 'lost';
  const k = stageKinds.kindOf(stage);
  if (k === 'won' || k === 'nasiya' || k === 'debtor') return 'won';
  if (k === 'lost') return 'lost';
  return 'new';
}

const isClosedStatus = (s) => s === 'won' || s === 'lost';

// Ombordan yechiladigan bosqichlar: sotuv yakunlangan (won/nasiya/debtor).
// Yo'qotilgan va oraliq bosqichlarda tovar omborda qoladi.
const SHIP_KINDS = new Set(['won', 'nasiya', 'debtor']);
function isShippingStage(stage) {
  if (!stage) return false;
  if (stage.isLost === true || stage.statusType === 'lost') return false;
  if (stage.isWon === true || stage.statusType === 'won') return true;
  const k = stageKinds.kindOf(stage);
  return !!(k && SHIP_KINDS.has(k));
}

/** "Qayta aloqa" / "Ko'tarmadi" turidagi bosqich — avtomatik qo'ng'iroq vazifasi kerak. */
function isCallbackStage(stage) {
  const k = stageKinds.kindOf(stage);
  return k === 'callback' || k === 'no_answer';
}

/* ─────────────────────────── ombor (atomik) ─────────────────────────── */

/**
 * Sdelka bosqichiga qarab omborni moslaydi — tranzaksiya ichida.
 *   shipping && !stockDecremented → 1 dona yechiladi (stock >= 1 sharti bilan,
 *                                   aks holda StockError);
 *   !shipping && stockDecremented → aynan yechilgan rangga 1 dona qaytariladi.
 * Qulf: deal.stockDecremented bayrog'i updateMany sharti bilan o'zgaradi —
 * parallel ikki so'rov ikki marta yecha olmaydi.
 * @returns {{ changed: boolean, stockDecremented: boolean }}
 */
async function syncStockWithStage(tx, txDeal, stage, { tenantId, userName, note } = {}) {
  if (!txDeal || !txDeal.warehouse || !txDeal.productName) {
    return { changed: false, stockDecremented: !!(txDeal && txDeal.stockDecremented) };
  }
  const shipping = isShippingStage(stage);
  // Sdelka MIQDORI (Deal.quantity, F-10) — ilgari har doim 1 dona yechilardi,
  // 3 ta konditsioner sotilsa ombordan 1 tasi ketardi.
  const qty = Math.max(1, Math.floor(Number(txDeal.quantity) || 1));

  if (shipping && !txDeal.stockDecremented) {
    const color = await resolveStockColor(tenantId, txDeal.warehouse, txDeal.productName, txDeal.productColor);
    const lock = await tx.deal.updateMany({
      where: { id: txDeal.id, tenantId, stockDecremented: false },
      data: { stockDecremented: true }
    });
    if (!lock.count) return { changed: false, stockDecremented: true }; // parallel so'rov allaqachon yechgan

    const dec = await tx.warehouseStock.updateMany({
      where: { tenantId, warehouse: txDeal.warehouse, productName: txDeal.productName, color, stock: { gte: qty } },
      data: { stock: { decrement: qty } }
    });
    if (!dec.count) {
      // Yetarli emas — tranzaksiya butunlay bekor bo'ladi (qulf ham qaytadi)
      const row = await tx.warehouseStock.findFirst({
        where: { tenantId, warehouse: txDeal.warehouse, productName: txDeal.productName, color }, select: { stock: true }
      });
      const displayColor = color && color !== 'oddiy' ? ` (${color})` : '';
      throw new StockError(
        `"${txDeal.warehouse}"da "${txDeal.productName}"${displayColor} zaxirasi yetarli emas: kerak ${qty} ta, qoldi ${(row && row.stock) || 0} ta — sdelkani "sotildi" bosqichiga o'tkazib bo'lmaydi.`
      );
    }
    await tx.warehouseLog.create({
      data: {
        tenantId, warehouse: txDeal.warehouse, productName: txDeal.productName, color,
        changeQty: -qty, action: 'ship', dealId: txDeal.id, notes: note || null, userName: userName || null
      }
    });
    return { changed: true, stockDecremented: true };
  }

  if (!shipping && txDeal.stockDecremented) {
    const lock = await tx.deal.updateMany({
      where: { id: txDeal.id, tenantId, stockDecremented: true },
      data: { stockDecremented: false }
    });
    if (!lock.count) return { changed: false, stockDecremented: false };

    // Aynan yechilgan rangga qaytariladi (oxirgi 'ship' logi); log yo'q
    // bo'lsa (eski yozuv) — hozirgi qoida bilan aniqlanadi.
    const lastShip = await tx.warehouseLog.findFirst({
      where: { tenantId, dealId: txDeal.id, action: 'ship' },
      orderBy: { id: 'desc' }, select: { color: true, warehouse: true, productName: true, changeQty: true }
    });
    // Aynan qancha yechilgan bo'lsa — shuncha qaytadi (miqdor keyin o'zgargan bo'lsa ham)
    const backQty = (lastShip && Math.abs(Number(lastShip.changeQty) || 0)) || qty;
    const warehouse = (lastShip && lastShip.warehouse) || txDeal.warehouse;
    const productName = (lastShip && lastShip.productName) || txDeal.productName;
    const whCfg = await require('./warehouseVariants').getConfig(tenantId, tx);
    const color = whCfg.variantEnabled === false ? 'oddiy'
      : ((lastShip && lastShip.color) || await resolveStockColor(tenantId, warehouse, productName, txDeal.productColor));

    await tx.warehouseStock.upsert({
      where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color } },
      update: { stock: { increment: backQty } },
      create: { tenantId, warehouse, productName, color, stock: backQty }
    });
    await tx.warehouseLog.create({
      data: { tenantId, warehouse, productName, color, changeQty: backQty, action: 'return', dealId: txDeal.id, notes: note || null, userName: userName || null }
    });
    return { changed: true, stockDecremented: false };
  }

  return { changed: false, stockDecremented: !!txDeal.stockDecremented };
}

/* ─────────────────────────── biznes qoidasi ─────────────────────────── */

/**
 * Yetkazib berish voronkasidagi sdelka "yutilgan"ga o'tganda transport
 * xarajati (yetkazish narxi, "[🚚 Transport]" izohi yoki Transport
 * xarajat yozuvi) bo'lishi shart — aks holda foyda hisobida yetkazish
 * narxi yo'qoladi. Ilgari bu qoida bosqich NOMIDA "99%"/"shopir" va
 * "100%" qidirib ishlardi — faqat bitta korxonaning nomlariga mos kelardi.
 */
async function assertTransportRule(tx, txDeal, fromStage, toStage, tenantId) {
  if (!toStage || statusForStage(toStage) !== 'won') return;
  const dlv = await deliveryPipelineIdSet(tx, tenantId);
  if (!dlv.size) return;
  const fromPipeline = (fromStage && fromStage.pipelineId) || txDeal.pipelineId;
  if (!dlv.has(fromPipeline)) return;

  if (Number(txDeal.deliveryPrice || 0) > 0) return;
  if ((txDeal.notes || '').includes('[🚚 Transport]')) return;
  const n = await tx.expense.count({
    where: { tenantId, category: { in: ['Transport', 'transport'] }, description: { contains: `Sdelka #${txDeal.id}` } }
  }).catch(() => 0);
  if (n > 0) return;

  throw new StageError(
    "Transport xarajati kiritilmadi! Sdelkani yakuniy bosqichga o'tkazishdan oldin yetkazish narxini kiriting (0 bo'lsa ham 'Mijoz o'zi olib ketdi' deb izoh qoldiring).",
    { requiresTransportExpense: true, dealId: txDeal.id }
  );
}

/* ─────────────────────────── asosiy o'tish ─────────────────────────── */

/**
 * @param {object} tx  — Prisma tranzaksiya klienti (prisma.$transaction(async tx => ...))
 * @param {object} p
 * @param {number} p.tenantId
 * @param {number} p.dealId
 * @param {object|null} p.fromStage   — joriy bosqich (id, name, kind, pipelineId...)
 * @param {object}      p.toStage     — yangi bosqich (to'liq qator: id, name, kind, isWon, isLost, statusType, pipelineId)
 * @param {number} p.userId
 * @param {string} [p.userName]
 * @param {string} [p.source]        — jurnal uchun: 'kanban' | 'edit' | 'bulk' | 'task' | 'import'
 * @param {string} [p.reason]        — yopilish sababi (izohga qo'shiladi)
 * @param {object} [p.nextCall]      — dealSignals.parseNextCall natijasi
 * @param {object} [p.extraData]     — deal.update'ga qo'shiladigan boshqa maydonlar
 * @param {boolean} [p.createTask=true] — qayta aloqa vazifasi yaratilsinmi
 * @param {Date}   [p.taskDueDate]   — avtomatik vazifa sanasi
 * @param {string} [p.taskDueTime]   — avtomatik vazifa vaqti (HH:MM)
 * @param {boolean} [p.enforceTransportRule=true]
 * @param {object} [p.include]       — qaytariladigan sdelka uchun include
 * @returns {Promise<{deal: object, status: string, closedAt: Date|null, stock: object, signal: object}>}
 */
async function applyStageTransition(tx, p) {
  const { tenantId, dealId, toStage, userId } = p;
  if (!toStage || !toStage.id) throw new StageError('Bosqich topilmadi');

  const txDeal = await tx.deal.findFirst({ where: { id: dealId, tenantId } });
  if (!txDeal) throw new StageError('Sdelka topilmadi', { status: 404 });

  const fromStage = p.fromStage || (txDeal.stageId ? await tx.pipelineStage.findUnique({ where: { id: txDeal.stageId } }) : null);
  const now = new Date();
  const status = statusForStage(toStage);
  const closedAt = isClosedStatus(status) ? now : null;

  if (p.enforceTransportRule !== false) await assertTransportRule(tx, txDeal, fromStage, toStage, tenantId);

  // 1) Ombor — bosqich o'zgarishidan OLDIN: yetmasa butun o'tish bekor
  const stock = await syncStockWithStage(tx, txDeal, toStage, {
    tenantId, userName: p.userName,
    note: `Sdelka #${txDeal.id} — ${isShippingStage(toStage) ? 'sotuv' : 'qaytarildi'}${p.source ? ' (' + p.source + ')' : ''}`
  });

  // 2) Tarix
  await tx.dealStageHistory.create({
    data: { tenantId, dealId, fromStageId: txDeal.stageId, toStageId: toStage.id, changedById: userId || null, changedAt: now }
  });

  // 3) Sdelkaning o'zi
  const data = {
    ...(p.extraData || {}),
    stageId: toStage.id,
    pipelineId: toStage.pipelineId || (p.extraData && p.extraData.pipelineId) || txDeal.pipelineId,
    status,
    closedAt,
    stageUpdatedAt: now
  };
  if (p.reason) {
    const base = data.notes !== undefined ? data.notes : txDeal.notes;
    data.notes = base ? `${base}\n[Tizim] Bosqich yopilish sababi: ${p.reason}` : `[Tizim] Bosqich yopilish sababi: ${p.reason}`;
  }
  const deal = await tx.deal.update({ where: { id: dealId }, data, ...(p.include ? { include: p.include } : {}) });

  // 4) Jurnal
  await tx.activityLog.create({
    data: {
      tenantId, dealId, userId: userId || null,
      action: "Bosqich o'zgartirildi",
      details: `${(fromStage && fromStage.name) || 'Bosqichsiz'} → ${toStage.name}${p.source === 'bulk' ? ' (ommaviy)' : p.source === 'task' ? " (Vazifalar bo'limidan)" : ''}${p.reason ? ' (Sabab: ' + p.reason + ')' : ''}`
    }
  });

  // 5) Lid signallari ("Ko'tarmadi" hisoblagichi, birinchi javob, keyingi qo'ng'iroq)
  const signal = await dealSignals.applyStageChange(tx, {
    tenantId, dealId, fromStage, toStage, userId,
    nextCall: p.nextCall, title: deal.productName, clientId: deal.clientId, createTask: p.createTask
  });

  // 6) Vazifalar (p.excludeTaskId — hozir yaratilayotgan/tahrirlanayotgan
  // vazifa; u avtomatik yopilmasin)
  const taskScope = { tenantId, dealId, completed: false, ...(p.excludeTaskId ? { id: { not: p.excludeTaskId } } : {}) };
  if (isClosedStatus(status)) {
    await tx.task.updateMany({
      where: taskScope,
      data: { completed: true, status: 'completed', completedAt: now, result: `Avtomatik yopildi: sdelka "${toStage.name}" bosqichiga o'tdi` }
    });
  } else if (isCallbackStage(toStage)) {
    // dealSignals "Ko'tarmadi" uchun keyingi qo'ng'iroq vazifasini o'zi
    // yaratgan bo'lishi mumkin — dublikat qilmaymiz.
    const signalMadeTask = !!(signal && signal.counted && p.nextCall && p.createTask !== false);
    if (p.createTask !== false && !signalMadeTask) {
      const open = await tx.task.findFirst({ where: { tenantId, dealId, completed: false }, select: { id: true } });
      if (!open) {
        const noAnswer = stageKinds.kindOf(toStage) === 'no_answer';
        await tx.task.create({
          data: {
            tenantId,
            title: (deal.productName || 'Sdelka') + " bo'yicha vazifa",
            description: noAnswer
              ? (deal.notes ? `${deal.notes}\n[Tizim] Telefon ko'tarmadi. Qayta aloqaga chiqish.` : "Telefon ko'tarmadi. Qayta aloqaga chiqish.")
              : (deal.notes || 'Avtomatik yaratilgan vazifa: mijoz bilan kelishilgan ishlarni bajarish'),
            dueDate: p.taskDueDate || (deal.deadline ? new Date(deal.deadline) : now),
            dueTime: p.taskDueTime || defaultDueTime(deal.deadline),
            actionType: 'Qayta aloqa',
            dealId,
            clientId: deal.clientId,
            assignedToId: deal.managerId || userId || null
          }
        });
      }
    }
  } else {
    // Oraliq bosqich: faqat AVTOMATIK qo'ng'iroq vazifalari yopiladi
    await tx.task.updateMany({
      where: { ...taskScope, actionType: 'Qayta aloqa' },
      data: { completed: true, status: 'completed', completedAt: now, result: `Avtomatik yopildi: sdelka "${toStage.name}" bosqichiga o'tdi` }
    });
  }

  return { deal, status, closedAt, stock, signal };
}

function defaultDueTime(deadline) {
  if (deadline) {
    const d = new Date(deadline);
    if (!isNaN(d.getTime())) {
      const h = String(d.getHours()).padStart(2, '0');
      const m = String(d.getMinutes()).padStart(2, '0');
      if (h !== '00' || m !== '00') return `${h}:${m}`;
    }
  }
  const now = new Date();
  now.setHours(now.getHours() + 1);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${now.getMinutes() < 30 ? '00' : '30'}`;
}

/**
 * Sdelka yaratilganda yoki bosqich o'zgarmagan tahrirda (masalan omborni
 * keyin tanlash) — bosqichga mos ombor holati. Tranzaksiya ichida.
 */
async function syncStockForDeal(tx, dealId, { tenantId, userName, note } = {}) {
  const txDeal = await tx.deal.findFirst({ where: { id: dealId, tenantId }, include: { stage: true } });
  if (!txDeal) return { changed: false, stockDecremented: false };
  return syncStockWithStage(tx, txDeal, txDeal.stage, { tenantId, userName, note });
}

/** O'chirishdan oldin — yechilgan tovarni qaytarish (tranzaksiya ichida). */
async function returnStockBeforeDelete(tx, txDeal, { tenantId, userName } = {}) {
  if (!txDeal || !txDeal.stockDecremented) return { changed: false };
  return syncStockWithStage(tx, txDeal, null, { tenantId, userName, note: `Sdelka #${txDeal.id} — o'chirildi, tovar qaytarildi` });
}

module.exports = {
  StageError,
  StockError,
  statusForStage,
  isShippingStage,
  isCallbackStage,
  applyStageTransition,
  syncStockWithStage,
  syncStockForDeal,
  returnStockBeforeDelete,
  defaultDueTime
};
