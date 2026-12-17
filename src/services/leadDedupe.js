/**
 * LEAD DUBLIKATI — bitta mijoz = bitta kartochka.
 * ═══════════════════════════════════════════════════════════════
 * Mijoz formani ikki marta to'ldirsa (yoki boshqa reklamadan qayta
 * yozsa) yangi kartochka OCHILMAYDI. Uning joriy (ochiq davrdagi)
 * kartochkasiga:
 *   • "🔁 Dublikat lead" yozuvi qo'shiladi (qachon, qayerdan, ism,
 *     telefon, forma/mahsulot, javoblar) — "Tarix va izohlar"da ko'rinadi;
 *   • Deal.duplicateCount +1 — kartochka burchagida "Dublikat ×N";
 *   • yangi formadagi javoblar kartochkada bo'sh bo'lgan maydonlarga yoziladi;
 *   • admin/menejerlarga xabar ketadi (mijoz qayta qiziqdi — tezroq javob).
 *
 * Kim dublikat: telefon raqamining OXIRGI 9 RAQAMI mijozning (yoki
 * kontaktning) 1- yoki 2-raqamiga mos kelsa. "+998 90 123-45-67",
 * "901234567" va "998901234567" — bitta odam. Faqat ochiq davr
 * kartochkalari hisobga olinadi: oy yopilgan bo'lsa (Tarix), yangi oyda
 * yangi kartochka ochiladi — bu yangi savdo imkoniyati.
 *
 * Texnik qayta yuborish (provayder javobni kutmay so'rovni bir necha
 * soniyada takrorlaydi): shu mijozdan RETRY_WINDOW_MS ichida aynan shu
 * manba va forma bilan kelgan so'rov hisoblagichni oshirmaydi.
 *
 * Modul: 'leadDedupe' (src/config/edition.js) — faqat 'selo'. Boshqa
 * tariflarda eski xatti-harakat (5 daqiqa ichida rad, keyin yangi kartochka).
 */
const prisma = require('../config/database');
const edition = require('../config/edition');

const RETRY_WINDOW_MS = 2 * 60 * 1000;
const MAX_DETAIL_LEN = 3000;

function enabled() {
  return edition.hasModule('leadDedupe');
}

/** Telefonning oxirgi 9 raqami (O'zbekiston raqami: operator kodi + 7 raqam). */
function last9(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}

/**
 * Shu telefon(lar) egasining ochiq davrdagi ENG SO'NGGI kartochkasi.
 * Mijoz (Client) yoki kontakt (Contact) raqami bo'yicha. Topilmasa null.
 */
async function findExistingDeal(tenantId, phones) {
  const keys = [...new Set((phones || []).map(last9).filter(Boolean))];
  if (!keys.length) return null;
  const phoneOr = keys.flatMap(k => [{ phone: { endsWith: k } }, { phone2: { endsWith: k } }]);
  return prisma.deal.findFirst({
    where: {
      tenantId,
      OR: [{ client: { OR: phoneOr } }, { contact: { OR: phoneOr } }]
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true, productName: true, customFields: true, createdAt: true,
      duplicateCount: true, lastDuplicateAt: true, managerId: true, clientId: true
    }
  });
}

function fmtDate(d) {
  const x = new Date(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(x.getDate())}.${p(x.getMonth() + 1)}.${x.getFullYear()} ${p(x.getHours())}:${p(x.getMinutes())}`;
}

function parseJson(raw) {
  if (!raw) return {};
  try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (_) { return {}; }
}

/**
 * Dublikatni mavjud kartochkaga yozadi.
 * @param {object} p
 * @param {number} p.tenantId
 * @param {{id:number}} p.deal          findExistingDeal natijasi
 * @param {string} p.source             'yuboraman' | 'make' | 'telegram' | 'meta' ...
 * @param {string} [p.name]
 * @param {string[]} [p.phones]
 * @param {string} [p.product]          forma / mahsulot nomi
 * @param {object} [p.answers]          forma javoblari (customFields)
 * @param {string} [p.extra]            qo'shimcha izoh (lead ID va h.k.)
 * @param {Function} [p.broadcast]
 * @returns {Promise<{deal:object, count:number, retry:boolean}>}
 */
/** Lead "kaliti": manba + forma/mahsulot (texnik qayta yuborishni tanish uchun). */
function leadKey(source, product) {
  return `${String(source || '').toLowerCase()}|${String(product || '').trim().toLowerCase()}`.slice(0, 190);
}

async function recordDuplicate({ tenantId, deal, source, name, phones, product, answers, extra, broadcast }) {
  const now = new Date();
  const fingerprint = leadKey(source, product);

  const result = await prisma.$transaction(async (tx) => {
    // Kartochkani tranzaksiya ichida qayta o'qiymiz (parallel so'rovlar)
    const fresh = await tx.deal.findFirst({
      where: { id: deal.id, tenantId, closedPeriodId: null },
      select: { id: true, customFields: true, duplicateCount: true, lastDuplicateAt: true, lastLeadKey: true, createdAt: true }
    });
    if (!fresh) return null;

    // Texnik qayta yuborish: oxirgi lead bilan AYNAN bir xil manba+forma va
    // RETRY_WINDOW_MS ichida — hisoblagich oshmaydi, yozuv qo'shilmaydi.
    const lastAt = fresh.lastDuplicateAt || fresh.createdAt;
    if (fresh.lastLeadKey === fingerprint && lastAt && now - new Date(lastAt) < RETRY_WINDOW_MS) {
      return { deal: fresh, count: fresh.duplicateCount, retry: true };
    }

    // Yangi javoblar — kartochkada BO'SH maydonlarga (mavjud qiymat bosib yozilmaydi)
    const data = { duplicateCount: { increment: 1 }, lastDuplicateAt: now, lastLeadKey: fingerprint };
    const incoming = answers && typeof answers === 'object' ? answers : {};
    if (Object.keys(incoming).length) {
      const current = parseJson(fresh.customFields);
      let changed = false;
      for (const [k, v] of Object.entries(incoming)) {
        if (v === null || v === undefined || v === '') continue;
        if (current[k] === undefined || current[k] === null || current[k] === '') { current[k] = v; changed = true; }
      }
      if (changed) data.customFields = JSON.stringify(current);
    }

    const updated = await tx.deal.update({ where: { id: fresh.id }, data, select: { id: true, duplicateCount: true } });
    const total = updated.duplicateCount + 1; // birinchi murojaat + dublikatlar

    const lines = [
      `🔁 Dublikat lead (${total}-murojaat) — ${fmtDate(now)}`,
      `Manba: ${source || 'noma\'lum'}${product ? ' · ' + product : ''}`,
      name ? `Ism: ${name}` : null,
      (phones || []).filter(Boolean).length ? `Telefon: ${(phones || []).filter(Boolean).join(', ')}` : null,
      ...Object.entries(incoming).slice(0, 15).map(([k, v]) => `${k}: ${v}`),
      extra || null
    ].filter(Boolean);
    await tx.activityLog.create({
      data: { tenantId, dealId: fresh.id, action: 'DUPLICATE_LEAD', details: lines.join('\n').slice(0, MAX_DETAIL_LEN) }
    });
    return { deal: fresh, count: updated.duplicateCount, retry: false };
  });

  if (!result) return null;
  if (!result.retry) {
    console.log(`[Lead Dublikat] Deal #${deal.id}: ${result.count + 1}-murojaat (${source}) — yangi kartochka ochilmadi`);
    // Mijoz qayta qiziqdi — admin/menejerlarga xabar
    try {
      const { sendPushToRole } = require('./pushService');
      const body = `${name || 'Mijoz'} qayta murojaat qildi (${result.count + 1}-marta) — ${product || source || ''}`;
      sendPushToRole('admin', { title: '🔁 Dublikat lead', body, url: `/deals?openDealId=${deal.id}` }, tenantId).catch(() => {});
    } catch (_) { /* push xizmati bo'lmasa — jim */ }
    if (typeof broadcast === 'function') {
      try {
        const fullDeal = await prisma.deal.findUnique({
          where: { id: deal.id },
          include: {
            client: { select: { id: true, name: true, company: true, phone: true, phone2: true, city: true } },
            manager: { select: { id: true, fullName: true, email: true, role: true } },
            stage: { select: { id: true, name: true, color: true, order: true } }
          }
        });
        broadcast({ type: 'deal_updated', dealId: deal.id, deal: fullDeal, tenantId });
      } catch (_) { /* UI keyingi yuklashda yangilanadi */ }
    }
  }
  return result;
}

/**
 * Bitta qadam: telefon bo'yicha mavjud kartochka bo'lsa — dublikat sifatida
 * yozadi va natijani qaytaradi; bo'lmasa null (chaqiruvchi yangi kartochka ochadi).
 * Modul o'chiq bo'lsa doim null.
 */
async function mergeIfDuplicate(opts) {
  if (!enabled()) return null;
  const existing = await findExistingDeal(opts.tenantId, opts.phones);
  if (!existing) return null;
  const r = await recordDuplicate({ ...opts, deal: existing });
  if (!r) return null;
  return { ...r, deal: { ...r.deal, id: existing.id, clientId: existing.clientId }, clientId: existing.clientId };
}

module.exports = { enabled, last9, leadKey, findExistingDeal, recordDuplicate, mergeIfDuplicate, RETRY_WINDOW_MS };
