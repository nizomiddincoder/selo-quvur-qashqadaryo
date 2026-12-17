/**
 * NASIYA JADVALI — yagona hisob qoidasi
 * ═══════════════════════════════════════════════════════════════
 * HAQIQAT MANBAI — to'lov reestri (DealPayment, src/services/dealPayments.js):
 * deal.paidAmount = reestr yig'indisi. Jadvaldagi oylarning qanchasi
 * yopilgani QO'LDA belgilanmaydi — har to'lovdan keyin shu yerda qayta
 * hisoblanadi (rebalance):
 *
 *   badal (jadvaldan tashqari qism) = amount − Σ(oylar)
 *   jadvalga tushgan pul            = max(0, paidAmount − badal)
 *   shu pul oylarga muddati bo'yicha (eng eskisidan) taqsimlanadi.
 *
 * Shu sababli: qisman to'lov (300k + 200k = 500k oy) to'g'ri yopiladi,
 * hech narsa ikki marta sanalmaydi, to'lov o'chirilsa oylar o'zi ochiladi,
 * parallel ikki to'lov bir-birini yo'qotmaydi (natija faqat yig'indiga bog'liq).
 * Eski formulalar (src/services/nasiyaPayment.js) shu servis bilan almashtirildi.
 *
 * Sanalar: oy muddati "sana" (soatsiz) — Toshkent vaqti bo'yicha o'sha kun
 * tugaguncha muddati o'tmagan hisoblanadi.
 */
const TZ = 'Asia/Tashkent';
const EPS = 0.5;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

class ScheduleError extends Error { constructor(m, status) { super(m); this.status = status || 400; } }

/** Toshkent bo'yicha kun kaliti: 'YYYY-MM-DD'. */
function dayKey(d) {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(x);
}
/** 'YYYY-MM-DD' → o'sha kunning Toshkent tushi (12:00 = UTC 07:00) — sana sifatida saqlash uchun. */
function dateOfKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 7, 0, 0));
  return isNaN(d.getTime()) || d.getUTCDate() !== Number(m[3]) ? null : d;
}
function daysBetween(fromKey, toKey) {
  const a = dateOfKey(fromKey), b = dateOfKey(toKey);
  if (!a || !b) return 0;
  return Math.round((b - a) / 86400000);
}
/** Oy qo'shish: 31-yanvar + 1 oy = 28/29-fevral (mart emas). */
function addMonthsKey(key, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  const y = Number(m[1]), mo = Number(m[2]) - 1 + n, day = Number(m[3]);
  const ty = y + Math.floor(mo / 12), tm = ((mo % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

const OYLAR = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
function monthLabel(key) { const m = /^(\d{4})-(\d{2})/.exec(String(key || '')); return m ? `${OYLAR[Number(m[2]) - 1]} ${m[1]}` : ''; }

/**
 * Jadval tuzish. total — shartnoma summasi; downPayment — boshlang'ich badal
 * (jadvalga kirmaydi); months — necha oy; firstDue — birinchi to'lov kuni.
 * Oylik summa butun songa yaxlitlanadi, qoldiq oxirgi oyga qo'shiladi.
 */
function buildSchedule({ total, downPayment = 0, months, firstDue }) {
  const T = round2(total), D = round2(downPayment);
  const n = Math.floor(Number(months));
  if (!(T > 0)) throw new ScheduleError("Shartnoma summasi 0 dan katta bo'lsin");
  if (!(D >= 0) || D >= T) throw new ScheduleError("Boshlang'ich to'lov 0 va shartnoma summasi orasida bo'lsin");
  if (!(n >= 1 && n <= 120)) throw new ScheduleError('Muddat 1 dan 120 oygacha');
  const first = dayKey(firstDue);
  if (!first || !dateOfKey(first)) throw new ScheduleError("Birinchi to'lov sanasi noto'g'ri");
  const rest = round2(T - D);
  const per = Math.floor(rest / n);
  const out = [];
  for (let i = 0; i < n; i++) {
    const key = addMonthsKey(first, i);
    out.push({ dueKey: key, dueDate: dateOfKey(key), amount: i === n - 1 ? round2(rest - per * (n - 1)) : per, month: monthLabel(key) });
  }
  return out;
}

/**
 * Oylar qoplanishini reestrdan qayta hisoblash (tranzaksiya ichida).
 * @returns {{ installments: object[], paidIds: number[] }} paidIds — shu chaqiruvda to'liq yopilganlar
 */
async function rebalance(tx, tenantId, dealId, now = new Date()) {
  const deal = await tx.deal.findFirst({ where: { id: dealId, tenantId }, select: { id: true, amount: true, paidAmount: true } });
  if (!deal) return { installments: [], paidIds: [] };
  const list = await tx.installment.findMany({ where: { tenantId, dealId }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] });
  if (!list.length) return { installments: [], paidIds: [] };
  const scheduled = list.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const badal = Math.max(0, round2((Number(deal.amount) || 0) - scheduled));
  let pool = Math.max(0, round2((Number(deal.paidAmount) || 0) - badal));
  const paidIds = [];
  const out = [];
  for (const it of list) {
    const need = round2(it.amount);
    const got = round2(Math.min(need, pool));
    pool = round2(pool - got);
    const full = need <= 0 || got >= need - EPS;
    const data = {};
    if (round2(it.paidAmount) !== got) data.paidAmount = got;
    if (it.paid !== full) data.paid = full;
    if (full && !it.paidAt) { data.paidAt = now; paidIds.push(it.id); }
    if (!full && it.paidAt) data.paidAt = null;
    out.push(Object.keys(data).length ? await tx.installment.update({ where: { id: it.id }, data }) : it);
  }
  return { installments: out, paidIds };
}

/** Oyda qolgan qarz. */
function leftOf(it) {
  const paid = it.paidAmount != null ? Number(it.paidAmount) : (it.paid ? Number(it.amount) : 0);
  return Math.max(0, round2(Number(it.amount) - paid));
}

/**
 * Shartnoma holati (faqat o'qish).
 * bucket: 'none' (muddati o'tgan qarz yo'q) | '1-30' | '31-60' | '60+'
 */
function status(deal, installments, todayKey = dayKey(new Date())) {
  const amount = round2(deal.amount), paid = round2(deal.paidAmount);
  const remaining = Math.max(0, round2(amount - paid));
  const list = (installments || []).slice().sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
  let overdueAmount = 0, oldest = null, next = null, paidMonths = 0;
  for (const it of list) {
    const left = leftOf(it);
    if (left <= EPS) { paidMonths++; continue; }
    const k = dayKey(it.dueDate);
    if (k && k < todayKey) { overdueAmount = round2(overdueAmount + left); if (!oldest) oldest = k; }
    else if (!next) next = { date: k, amount: left, id: it.id };
  }
  const overdueDays = oldest ? daysBetween(oldest, todayKey) : 0;
  return {
    amount, paid, remaining, closed: amount > 0 && remaining <= EPS,
    months: list.length, paidMonths,
    overdueAmount: Math.min(overdueAmount, remaining), overdueDays, overdueSince: oldest,
    bucket: !overdueDays ? 'none' : overdueDays <= 30 ? '1-30' : overdueDays <= 60 ? '31-60' : '60+',
    next: remaining > EPS ? next : null,
    percent: amount > 0 ? Math.min(100, Math.round(paid * 100 / amount)) : 0
  };
}

module.exports = { buildSchedule, rebalance, status, leftOf, dayKey, dateOfKey, addMonthsKey, daysBetween, monthLabel, ScheduleError, TZ };
