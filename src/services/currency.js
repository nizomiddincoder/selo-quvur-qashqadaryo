/**
 * VALYUTA — Markaziy bank kursi va asosiy (hisobot) valyutasi.
 * ═══════════════════════════════════════════════════════════════
 * Har sdelkaning O'Z valyutasi bor (Deal.currency: UZS | USD | EUR):
 * mijoz bilan $ da kelishilsa $ da yoziladi. Hisobotlar (Tahlil, KPI,
 * Tarix, eksport) esa hammasini bitta ASOSIY valyutada jamlaydi —
 * Sozlamalar → Valyuta (CompanySettings.currency).
 *
 * Konvertatsiya: har yozuv O'Z SANASIDAGI Markaziy bank kursi bilan
 * (sdelka — yaratilgan kun, xarajat — sanasi). Shu sababli kurs
 * o'zgarsa ham o'tgan hisobot raqamlari o'zgarmaydi va bir xil so'rov
 * har doim bir xil javob beradi.
 *
 * Kurslar: https://cbu.uz (rasmiy JSON API). Server ishga tushganda va
 * har 3 soatda yangilanadi, ExchangeRate jadvalida saqlanadi — internet
 * uzilsa ham oxirgi ma'lum kurs bilan ishlayveradi. Kerakli eski kunlar
 * kursi bir marta yuklab olinadi (backfill).
 *
 * Modul 'multiCurrency' (src/config/edition.js) yoqilmagan tarifda hamma
 * narsa avvalgidek so'mda: konvertatsiya yo'q, belgi "so'm".
 */
const prisma = require('../config/database');
const edition = require('../config/edition');

const BASE = 'UZS';
const SUPPORTED = ['UZS', 'USD', 'EUR'];
const FOREIGN = SUPPORTED.filter(c => c !== BASE);
const SYMBOL = { UZS: "so'm", USD: '$', EUR: '€' };
const NAME = { UZS: "So'm", USD: 'AQSH dollari', EUR: 'Yevro' };
const DECIMALS = { UZS: 0, USD: 2, EUR: 2 };
const CBU_URL = 'https://cbu.uz/uz/arkhiv-kursov-valyut/json/all/';
const REFRESH_MS = 3 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;
// Kerakli kun uchun shuncha kun ichida kurs bo'lsa, qayta yuklanmaydi
// (dam olish/bayram kunlari Markaziy bank kurs e'lon qilmaydi).
const BACKFILL_WINDOW_DAYS = 7;

function enabled() {
  return edition.hasModule('multiCurrency');
}

function isSupported(ccy) {
  return typeof ccy === 'string' && SUPPORTED.includes(ccy);
}

/** Mahalliy sana → "YYYY-MM-DD" (server soati Asia/Tashkent). */
function dayKey(d) {
  const x = d instanceof Date ? d : new Date(d);
  if (isNaN(x.getTime())) return null;
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}

// ── Xotiradagi kesh: ccy -> [{date, rate}] (sana bo'yicha tartiblangan) ──
let cache = new Map();
let cacheLoadedAt = 0;

async function loadCache() {
  const rows = await prisma.exchangeRate.findMany({ orderBy: [{ ccy: 'asc' }, { date: 'asc' }] }).catch(() => []);
  const next = new Map();
  for (const r of rows) {
    if (!next.has(r.ccy)) next.set(r.ccy, []);
    next.get(r.ccy).push({ date: r.date, rate: r.rate });
  }
  cache = next;
  cacheLoadedAt = Date.now();
}

async function ensureCache() {
  if (!cacheLoadedAt || Date.now() - cacheLoadedAt > 10 * 60 * 1000) await loadCache();
}

/**
 * `date` kuni amalda bo'lgan kurs (1 ccy = ? so'm): shu kundan oldingi
 * eng yaqin kurs; u bo'lmasa (juda eski sana) — ma'lum eng birinchi kurs.
 * Umuman kurs yo'q bo'lsa null.
 */
function rateOn(ccy, date) {
  if (ccy === BASE) return 1;
  const list = cache.get(ccy);
  if (!list || !list.length) return null;
  const key = typeof date === 'string' ? date : dayKey(date || new Date());
  if (!key) return list[list.length - 1].rate;
  let lo = 0, hi = list.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].date <= key) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 ? list[found].rate : list[0].rate;
}

function latest(ccy) {
  const list = cache.get(ccy);
  return list && list.length ? list[list.length - 1] : null;
}

const roundTo = (n, ccy) => {
  const f = 10 ** (DECIMALS[ccy] ?? 2);
  return Math.round((Number(n) || 0) * f) / f;
};

/**
 * Summani bir valyutadan boshqasiga `date` kunidagi kurs bilan o'tkazadi.
 * Kurs topilmasa — null (chaqiruvchi qaror qiladi; jimgina noto'g'ri raqam yo'q).
 */
function convert(amount, from, to, date) {
  const n = Number(amount) || 0;
  const f = isSupported(from) ? from : BASE;
  const t = isSupported(to) ? to : BASE;
  if (f === t || n === 0) return roundTo(n, t);
  const inBase = f === BASE ? n : (() => { const r = rateOn(f, date); return r ? n * r : null; })();
  if (inBase === null) return null;
  if (t === BASE) return roundTo(inBase, t);
  const r = rateOn(t, date);
  return r ? roundTo(inBase / r, t) : null;
}

// ── Markaziy bankdan yuklash ──
function parseCbuDate(s) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(s || ''));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

async function fetchCbu(dateKey) {
  const url = CBU_URL + (dateKey ? `${dateKey}/` : '');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  if (t.unref) t.unref();
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('kutilmagan javob');
    const out = [];
    for (const row of data) {
      if (!FOREIGN.includes(row.Ccy)) continue;
      const rate = Number(String(row.Rate).replace(',', '.')) / (Number(row.Nominal) || 1);
      const date = parseCbuDate(row.Date);
      // Aql-hush tekshiruvi: buzilgan javob bazaga yozilmasin
      if (!date || !Number.isFinite(rate) || rate <= 0 || rate > 1e7) continue;
      out.push({ ccy: row.Ccy, date, rate });
    }
    return out;
  } finally {
    clearTimeout(t);
  }
}

async function store(rows) {
  for (const r of rows) {
    await prisma.exchangeRate.upsert({
      where: { ccy_date: { ccy: r.ccy, date: r.date } },
      update: { rate: r.rate, fetchedAt: new Date() },
      create: { ccy: r.ccy, date: r.date, rate: r.rate }
    });
  }
}

let lastError = null;
let lastFetchAt = null;

/** Bugungi kursni yangilaydi. Xato bo'lsa — eski kurs bilan davom etiladi. */
async function refreshToday() {
  try {
    const rows = await fetchCbu(null);
    if (!rows.length) throw new Error("kurs topilmadi");
    await store(rows);
    lastError = null;
    lastFetchAt = new Date();
    await loadCache();
    return rows;
  } catch (e) {
    lastError = e.message;
    console.warn('[Valyuta] Markaziy bank kursini olib bo\'lmadi:', e.message, '— oxirgi ma\'lum kurs ishlatiladi');
    await loadCache();
    return [];
  }
}

/** Berilgan kunlar uchun kurs yo'q bo'lsa Markaziy bankdan yuklaydi (bir marta). */
async function backfill(dateKeys, { delayMs = 250, limit = 400 } = {}) {
  await ensureCache();
  const need = [];
  for (const key of [...new Set(dateKeys.filter(Boolean))].sort()) {
    const missing = FOREIGN.some(ccy => {
      const list = cache.get(ccy) || [];
      const from = addDays(key, -BACKFILL_WINDOW_DAYS);
      return !list.some(r => r.date <= key && r.date >= from);
    });
    if (missing) need.push(key);
  }
  let fetched = 0;
  for (const key of need.slice(0, limit)) {
    try {
      const rows = await fetchCbu(key);
      await store(rows);
      fetched++;
      // Yuklangan kurs keyingi kunlarni ham qoplaydi — keshni yangilab boramiz
      for (const r of rows) {
        if (!cache.has(r.ccy)) cache.set(r.ccy, []);
        const list = cache.get(r.ccy);
        if (!list.some(x => x.date === r.date)) { list.push({ date: r.date, rate: r.rate }); list.sort((a, b) => a.date < b.date ? -1 : 1); }
      }
    } catch (e) {
      console.warn(`[Valyuta] ${key} kursini olib bo'lmadi:`, e.message);
    }
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
  }
  await loadCache();
  return { needed: need.length, fetched };
}

/** Sozlamadagi asosiy valyuta (modul yo'q bo'lsa doim so'm). */
async function reportCurrency(tenantId) {
  if (!enabled()) return BASE;
  const s = await prisma.companySettings.findFirst({ where: { tenantId }, select: { currency: true } }).catch(() => null);
  return s && isSupported(s.currency) ? s.currency : BASE;
}

/**
 * Hisobot konteksti: shu kompaniyaning asosiy valyutasi va yozuvlarni
 * unga o'tkazuvchi funksiyalar. Hisobot endpointlari ma'lumotni olgach
 * BIR MARTA normalize qiladi — keyingi formulalar o'zgarishsiz qoladi.
 */
async function context(tenantId) {
  await ensureCache();
  const currency = await reportCurrency(tenantId);
  const on = enabled();
  let missing = 0;
  const conv = (amount, from, date) => {
    if (!on) return Number(amount) || 0;
    const v = convert(amount, from, currency, date);
    if (v === null) { missing++; return Number(amount) || 0; }
    return v;
  };
  const MONEY_FIELDS = ['amount', 'paidAmount', 'costPrice', 'deliveryPrice'];
  return {
    currency,
    symbol: SYMBOL[currency],
    enabled: on,
    get missingRates() { return missing; },
    /** Bitta qiymat: `from` valyutasidan asosiy valyutaga. */
    convert: (amount, from, date) => conv(amount, from || BASE, date),
    /** Sdelka(lar)ning pul maydonlari asosiy valyutaga (asl qiymat _orig'da). */
    normalizeDeal(d) {
      if (!d || !on) return d;
      const from = isSupported(d.currency) ? d.currency : BASE;
      if (from === currency) return d;
      const out = { ...d, currency, _origCurrency: from };
      for (const f of MONEY_FIELDS) if (d[f] !== undefined && d[f] !== null) out[f] = conv(d[f], from, d.createdAt);
      return out;
    },
    normalizeDeals(list) { return Array.isArray(list) ? list.map(d => this.normalizeDeal(d)) : list; },
    /** Xarajatlar so'mda kiritiladi — sanasidagi kurs bilan. */
    normalizeExpense(e) {
      if (!e || !on || currency === BASE) return e;
      return { ...e, amount: conv(e.amount, BASE, e.date || e.createdAt) };
    },
    normalizeExpenses(list) { return Array.isArray(list) ? list.map(e => this.normalizeExpense(e)) : list; },
    /** So'mdagi qiymat (oylik, KPI) — bugungi kurs bilan asosiy valyutaga. */
    fromSom: (amount, date) => conv(amount, BASE, date || new Date()),
    /** Brauzer uchun: asosiy valyuta va bugungi kurslar. */
    publicInfo() {
      const rates = {};
      for (const c of FOREIGN) { const l = latest(c); if (l) rates[c] = l; }
      return { enabled: on, currency, symbol: SYMBOL[currency], decimals: DECIMALS[currency], rates, symbols: SYMBOL };
    }
  };
}

/** Sozlamalar sahifasi uchun holat. */
async function status() {
  await ensureCache();
  const rates = {};
  for (const c of FOREIGN) { const l = latest(c); if (l) rates[c] = l; }
  return { enabled: enabled(), rates, lastFetchAt, lastError, source: 'cbu.uz' };
}

// ── Fon jarayoni ──
let timer = null;
async function start() {
  if (!enabled() || timer) return;
  await refreshToday();
  // Eski sdelka/xarajat kunlari uchun kurs (bir marta)
  try {
    const ALL = prisma.ALL_PERIODS;
    const [deals, expenses] = await Promise.all([
      prisma.deal.findMany({ where: { ...ALL }, select: { createdAt: true } }),
      prisma.expense.findMany({ where: { ...ALL }, select: { date: true, createdAt: true } })
    ]);
    const keys = [...deals.map(d => dayKey(d.createdAt)), ...expenses.map(e => dayKey(e.date || e.createdAt))];
    const r = await backfill(keys);
    if (r.needed) console.log(`[Valyuta] Eski kunlar kursi: ${r.fetched}/${r.needed} ta kun yuklandi`);
  } catch (e) {
    console.warn('[Valyuta] backfill:', e.message);
  }
  timer = setInterval(() => { refreshToday().catch(() => {}); }, REFRESH_MS);
  if (timer.unref) timer.unref();
}

function stop() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = {
  BASE, SUPPORTED, SYMBOL, NAME, DECIMALS,
  enabled, isSupported, dayKey, rateOn, convert, reportCurrency, context, status,
  refreshToday, backfill, loadCache, start, stop,
  __setCacheForTests(map) { cache = map; cacheLoadedAt = Date.now(); },
  __parseCbuDate: parseCbuDate
};
