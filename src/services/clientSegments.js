'use strict';

/**
 * clientSegments — mijozlar bazasini xaridlar bo'yicha guruhlash.
 *
 * Mijozlar sahifasi har mijoz uchun qisqa xulosa (nechta xarid, qancha summa,
 * qancha qarz, oxirgi xarid qachon, nima olgan) va segmentlar ro'yxatini oladi:
 *   xaridor · doimiy (2+ xarid) · bir marta olgan · qarzi bor · to'lovi kechikkan ·
 *   uzoq qaytmagan · jarayonda · rad etgan · sdelkasiz · yangi.
 *
 * Qoidalar Tahlil va mijoz kartochkasi bilan bir xil:
 *   • xarid = yutilgan sdelka (bosqichning isWon bayrog'i yoki status='won');
 *   • "yetkazib berish" voronkasidagi sdelkalar sanalmaydi — bitta savdo ikki
 *     marta xarid bo'lib chiqmasin (src/utils/deliveryPipelines.js);
 *   • HAMMA davrlar hisobga olinadi (yopilgan oylar ham) — ilgari ro'yxat faqat
 *     ochiq davrni ko'rardi va o'tgan oydagi xaridor "Sdelkasiz" bo'lib qolardi;
 *   • summalar valyuta bo'yicha alohida (so'm va dollar qo'shilmaydi).
 */

const sched = require('./nasiyaSchedule');
const { isWonDeal, isLostDeal } = require('../utils/dealStatus');

const DAY = 86400000;
/** Oxirgi xariddan shuncha kun o'tsa — "uzoq qaytmagan" */
const SLEEP_DAYS = 90;
/** Bazaga shuncha kun ichida qo'shilgan — "yangi" */
const NEW_DAYS = 30;

const SEGMENTS = [
  { key: 'buyer',      label: 'Xaridorlar',        hint: 'Kamida bitta xarid qilgan' },
  { key: 'repeat',     label: 'Doimiy mijozlar',   hint: 'Ikki va undan ko\'p marta xarid qilgan' },
  { key: 'once',       label: 'Bir marta olgan',   hint: 'Faqat bitta xarid — qayta sotish imkoniyati' },
  { key: 'debt',       label: 'Qarzi bor',         hint: 'Xarid uchun to\'lanmagan qoldiq bor' },
  { key: 'overdue',    label: 'To\'lovi kechikkan', hint: 'Nasiya jadvali bo\'yicha muddati o\'tgan to\'lov bor' },
  { key: 'sleeping',   label: 'Uzoq qaytmagan',    hint: `Oxirgi xariddan ${SLEEP_DAYS} kundan ko'p o'tgan` },
  { key: 'inprogress', label: 'Jarayonda',         hint: 'Ochiq sdelkasi bor, hali xarid qilmagan' },
  { key: 'lost',       label: 'Rad etgan',         hint: 'Sdelkalari faqat bekor bo\'lgan' },
  { key: 'nodeal',     label: 'Sdelkasiz',         hint: 'Bazada bor, lekin sdelka ochilmagan' },
  { key: 'new',        label: 'Yangi',             hint: `So'nggi ${NEW_DAYS} kunda qo'shilgan` }
];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Bitta mijozning sdelkalaridan xulosa.
 * @param {object} client   { createdAt, debt? }
 * @param {Array}  deals    stage { isWon, isLost, pipelineId } va installments bilan
 * @param {object} opts     { deliveryIds:Set<number>, today:string(YYYY-MM-DD), now:Date, canDebt:boolean }
 */
function summarize(client, deals, opts = {}) {
  const deliveryIds = opts.deliveryIds || new Set();
  const today = opts.today || sched.dayKey(new Date());
  const now = opts.now || new Date();

  const sales = (deals || []).filter(d => !(d.stage && deliveryIds.has(d.stage.pipelineId)));
  const totals = {};
  const products = new Map();     // nom → necha marta olingan
  let won = 0, lost = 0, open = 0, overdueDays = 0;
  let firstBuyAt = null, lastBuyAt = null, lastDealAt = null;
  let source = null, sourceAt = null;

  for (const d of sales) {
    const created = d.createdAt ? new Date(d.createdAt) : null;
    if (created && (!lastDealAt || created > lastDealAt)) lastDealAt = created;
    // Manba — mijozni birinchi olib kelgan sdelkadan
    if (d.source && created && (!sourceAt || created < sourceAt)) { source = String(d.source); sourceAt = created; }

    if (isWonDeal(d)) {
      won++;
      const cur = d.currency || 'UZS';
      const t = totals[cur] || (totals[cur] = { currency: cur, bought: 0, paid: 0, remaining: 0, overdue: 0 });
      const amount = num(d.amount);
      const paid = num(d.paidAmount);
      t.bought += amount;
      t.paid += paid;
      t.remaining += Math.max(0, amount - paid);
      if (d.installments && d.installments.length) {
        const st = sched.status(d, d.installments, today);
        if (st && st.overdueAmount > 0) {
          t.overdue += st.overdueAmount;
          overdueDays = Math.max(overdueDays, st.overdueDays || 0);
        }
      }
      const at = new Date(d.closedAt || d.createdAt);
      if (!firstBuyAt || at < firstBuyAt) firstBuyAt = at;
      if (!lastBuyAt || at > lastBuyAt) lastBuyAt = at;
      const p = String(d.productName || '').trim();
      if (p) products.set(p, (products.get(p) || 0) + 1);
    } else if (isLostDeal(d)) {
      lost++;
    } else {
      open++;
    }
  }

  const totalList = Object.values(totals).sort((a, b) => (a.currency === 'UZS' ? -1 : b.currency === 'UZS' ? 1 : 0));
  const manualDebt = opts.canDebt ? num(client.debt) : 0;
  const hasDebt = totalList.some(t => t.remaining > 0.5) || manualDebt > 0.5;
  const hasOverdue = totalList.some(t => t.overdue > 0.5);
  const sinceBuy = lastBuyAt ? Math.floor((now - lastBuyAt) / DAY) : null;
  const ageDays = client.createdAt ? Math.floor((now - new Date(client.createdAt)) / DAY) : null;

  const segments = [];
  if (won > 0) segments.push('buyer');
  if (won >= 2) segments.push('repeat');
  if (won === 1) segments.push('once');
  if (hasDebt) segments.push('debt');
  if (hasOverdue) segments.push('overdue');
  if (won > 0 && sinceBuy !== null && sinceBuy > SLEEP_DAYS) segments.push('sleeping');
  if (won === 0 && open > 0) segments.push('inprogress');
  if (won === 0 && open === 0 && lost > 0) segments.push('lost');
  if (!sales.length) segments.push('nodeal');
  if (ageDays !== null && ageDays <= NEW_DAYS) segments.push('new');

  return {
    deals: sales.length,
    won, lost, open,
    totals: totalList,
    manualDebt,
    overdueDays,
    firstBuyAt, lastBuyAt, lastDealAt,
    daysSinceBuy: sinceBuy,
    // Eng ko'p olingani birinchi
    products: [...products.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    source,
    segments
  };
}

module.exports = { SEGMENTS, SLEEP_DAYS, NEW_DAYS, summarize };
