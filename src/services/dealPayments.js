/**
 * SDELKA TO'LOVLARI — to'lovlar daftari (1-to'lov, 2-to'lov, ...).
 *
 * Sdelka summasi bo'lib-bo'lib to'lanadi: masalan shartnoma bo'yicha 50%
 * boshlang'ich to'lov, qolgani platforma topshirilganda. Har bir tushum —
 * alohida DealPayment yozuvi (summa, sana, usul, izoh, kim kiritgan).
 *
 * YAGONA HAQIQAT MANBAI — shu daftar. Deal.paidAmount har o'zgarishda
 * daftardan qayta hisoblanadi, shuning uchun Tahlil, KPI va Tarix (oy
 * yakuni) hisobotlari o'zgarishsiz to'g'ri ishlaydi va "To'langan" raqami
 * hech qachon to'lovlar yig'indisidan farq qilmaydi.
 *
 * Eski sdelkalar: daftar paydo bo'lishidan oldin paidAmount qo'lda
 * kiritilgan. Bunday sdelka birinchi marta ochilganda o'sha summa bitta
 * "avval kiritilgan to'lov" yozuviga aylantiriladi (ensureLedger) — pul
 * yo'qolmaydi va keyingi to'lovlar unga qo'shiladi.
 */
const prisma = require('../config/database');

const SYM = { UZS: "so'm", USD: '$', EUR: '€' };
const METHODS = { cash: 'Naqd', card: 'Karta', transfer: "Pul o'tkazmasi", other: 'Boshqa' };
const MAX_AMOUNT = 1e12;
const MAX_PAYMENTS = 100;
// Float yig'indisidagi tiyin farqi "ortiqcha to'lov" deb hisoblanmasin
const EPS = 0.5;

class PaymentError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Daftar bo'yicha Deal.paidAmount ni qayta hisoblaydi. */
async function syncPaid(tx, tenantId, dealId) {
  const agg = await tx.dealPayment.aggregate({ where: { tenantId, dealId }, _sum: { amount: true } });
  const paid = round2(agg._sum.amount || 0);
  await tx.deal.updateMany({ where: { id: dealId, tenantId }, data: { paidAmount: paid } });
  return paid;
}

/**
 * Eski (daftarsiz) sdelkada qo'lda kiritilgan paidAmount bo'lsa — uni
 * bitta yozuvga aylantiradi. Takror chaqirilsa hech narsa qilmaydi.
 */
async function ensureLedger(tenantId, deal) {
  const legacy = round2(deal.paidAmount);
  if (legacy <= 0) return;
  await prisma.$transaction(async (tx) => {
    const has = await tx.dealPayment.count({ where: { tenantId, dealId: deal.id } });
    if (has) return;
    await tx.dealPayment.create({
      data: {
        tenantId, dealId: deal.id, amount: legacy,
        paidAt: deal.updatedAt || deal.createdAt || new Date(),
        note: 'Avval kiritilgan to\'lov'
      }
    });
  });
}

function shape(deal, rows, users) {
  const nameOf = (id) => { const u = users.find(x => x.id === id); return u ? (u.fullName || u.email) : null; };
  const total = round2(deal.amount);
  const paid = round2(rows.reduce((s, r) => s + (r.amount || 0), 0));
  return {
    dealId: deal.id,
    currency: deal.currency || 'UZS',
    amount: total,
    paid,
    remaining: round2(Math.max(total - paid, 0)),
    overpaid: round2(Math.max(paid - total, 0)),
    percent: total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : (paid > 0 ? 100 : 0),
    methods: METHODS,
    payments: rows.map((r, i) => ({
      id: r.id, n: i + 1, amount: round2(r.amount), paidAt: r.paidAt,
      method: r.method, methodLabel: r.method ? (METHODS[r.method] || r.method) : null,
      note: r.note, createdBy: nameOf(r.createdById), createdAt: r.createdAt
    }))
  };
}

/** Sdelkaning to'lovlari va yakuni. `deal` — kirish huquqi allaqachon tekshirilgan sdelka. */
async function list(tenantId, deal) {
  await ensureLedger(tenantId, deal);
  const rows = await prisma.dealPayment.findMany({
    where: { tenantId, dealId: deal.id },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }]
  });
  const ids = [...new Set(rows.map(r => r.createdById).filter(Boolean))];
  const users = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids }, tenantId }, select: { id: true, fullName: true, email: true } })
    : [];
  return shape(deal, rows, users);
}

function parseAmount(v) {
  const n = typeof v === 'number' ? v : Number(String(v == null ? '' : v).replace(/[\s,_]/g, ''));
  if (!Number.isFinite(n) || n <= 0) throw new PaymentError("To'lov summasi 0 dan katta bo'lishi kerak");
  if (n > MAX_AMOUNT) throw new PaymentError("To'lov summasi juda katta");
  return round2(n);
}

function parsePaidAt(v) {
  if (v === undefined || v === null || v === '') return new Date();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim());
  if (!m) throw new PaymentError("Sana formati noto'g'ri (YYYY-MM-DD)");
  const now = new Date();
  // Kun tanlanadi; vaqt sifatida hozirgi soat qo'yiladi — bir kunda
  // kiritilgan to'lovlar kiritilish tartibida turadi.
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), now.getHours(), now.getMinutes(), now.getSeconds());
  if (isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1) throw new PaymentError("Sana noto'g'ri");
  if (d.getTime() - now.getTime() > 24 * 3600 * 1000) throw new PaymentError("Kelajak sanasi bilan to'lov kiritib bo'lmaydi");
  if (d.getFullYear() < 2000) throw new PaymentError("Sana noto'g'ri");
  return d;
}

/**
 * To'lov qo'shadi. Qoldiqdan ortiq to'lov rad etiladi: aks holda xato
 * terilgan bitta nol (5 000 000 → 50 000 000) hisobotga "ortiqcha tushum"
 * bo'lib kirardi. Haqiqatan ko'p to'langan bo'lsa — avval sdelka summasi
 * tuzatiladi.
 */
async function add({ tenantId, deal, userId, amount, paidAt, method, note }) {
  const value = parseAmount(amount);
  const when = parsePaidAt(paidAt);
  const how = method && Object.prototype.hasOwnProperty.call(METHODS, method) ? method : null;
  const text = typeof note === 'string' && note.trim() ? note.trim().replace(/[<>]/g, '').slice(0, 300) : null;

  await ensureLedger(tenantId, deal);

  return prisma.$transaction(async (tx) => {
    // Sdelkani tranzaksiya ichida qayta o'qiymiz: summa shu orada o'zgargan bo'lishi mumkin
    const fresh = await tx.deal.findFirst({ where: { id: deal.id, tenantId, closedPeriodId: null }, select: { id: true, amount: true, currency: true } });
    if (!fresh) throw new PaymentError('Sdelka topilmadi', 404);
    const total = round2(fresh.amount);
    if (total <= 0) throw new PaymentError("Avval sdelka summasini kiriting va saqlang — to'lov shu summaga nisbatan hisoblanadi");

    const agg = await tx.dealPayment.aggregate({ where: { tenantId, dealId: deal.id }, _sum: { amount: true }, _count: true });
    if (agg._count >= MAX_PAYMENTS) throw new PaymentError(`Bitta sdelkaga ${MAX_PAYMENTS} tadan ortiq to'lov kiritib bo'lmaydi`);
    const paid = round2(agg._sum.amount || 0);
    const remaining = round2(total - paid);
    if (value > remaining + EPS) {
      throw new PaymentError(remaining > 0
        ? `To'lov qoldiqdan ko'p: qoldiq ${remaining.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ${SYM[fresh.currency] || "so'm"}. Ko'proq to'langan bo'lsa, avval sdelka summasini o'zgartiring.`
        : "Sdelka to'liq to'langan. Qo'shimcha to'lov bo'lsa, avval sdelka summasini o'zgartiring.");
    }

    const row = await tx.dealPayment.create({
      data: { tenantId, dealId: deal.id, amount: value, paidAt: when, method: how, note: text, createdById: userId || null }
    });
    const newPaid = await syncPaid(tx, tenantId, deal.id);
    // Nasiya jadvali bo'lsa — oylar qoplanishi shu yig'indidan qayta hisoblanadi
    const schedule = await require('./nasiyaSchedule').rebalance(tx, tenantId, deal.id);
    return { payment: row, n: agg._count + 1, paid: newPaid, total, fullyPaid: newPaid >= total - EPS, schedule };
  });
}

/** To'lovni o'chiradi (xato kiritilgan bo'lsa). */
async function remove({ tenantId, dealId, paymentId }) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.dealPayment.findFirst({ where: { id: paymentId, tenantId, dealId } });
    if (!row) throw new PaymentError("To'lov topilmadi", 404);
    await tx.dealPayment.delete({ where: { id: row.id } });
    const paid = await syncPaid(tx, tenantId, dealId);
    await require('./nasiyaSchedule').rebalance(tx, tenantId, dealId);
    return { payment: row, paid };
  });
}

/** Sdelkada to'lov yozuvlari bormi (bo'lsa paidAmount qo'lda o'zgartirilmaydi). */
async function hasLedger(tenantId, dealId) {
  return (await prisma.dealPayment.count({ where: { tenantId, dealId } })) > 0;
}

module.exports = { list, add, remove, hasLedger, ensureLedger, syncPaid, METHODS, PaymentError };
