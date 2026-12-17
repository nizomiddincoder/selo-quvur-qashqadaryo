/**
 * Shared "period filter" resolver — turns the dashboard's filter dropdown
 * value (today / yesterday / day-before-yesterday / week / month /
 * last-month / range / all) into a {gte, lte} Date range.
 *
 * Previously dashboard.js had its own full implementation (buildWhere) and
 * export.js had a second, much thinner one that only understood 'today',
 * 'month' and 'range' — every other value (yesterday, day-before-yesterday,
 * week, last-month) silently fell through to "all time" there. That meant
 * choosing e.g. "Kecha" (yesterday) in the dashboard and clicking "Excel
 * eksport" downloaded the *entire* history instead of yesterday's data —
 * no crash, just quietly wrong numbers that don't match what's on screen.
 * Both routes now share this one implementation so they can never diverge
 * again.
 *
 * @param {string} filter
 * @param {{startDate?: string, endDate?: string}} [query] — only read for filter === 'range'
 * @returns {{gte: Date, lte: Date} | undefined} undefined means "no date restriction"
 */
function getDateRange(filter, query = {}) {
  if (!filter || filter === 'all') return undefined;

  const now = new Date();
  let start = new Date(now);
  let end = new Date(now);

  if (filter === 'today') {
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
  } else if (filter === 'yesterday') {
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() - 1);
    end.setHours(23, 59, 59, 999);
  } else if (filter === 'day-before-yesterday') {
    start.setDate(start.getDate() - 2);
    start.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() - 2);
    end.setHours(23, 59, 59, 999);
  } else if (filter === 'week') {
    const day = now.getDay();
    const diff = (day === 0 ? -6 : 1) - day; // Monday-start week
    start.setDate(now.getDate() + diff);
    start.setHours(0, 0, 0, 0);
    end = new Date(now);
    end.setHours(23, 59, 59, 999);
  } else if (filter === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  } else if (filter === 'last-month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
  } else if (filter === 'range') {
    if (query.startDate && query.endDate) {
      start = new Date(query.startDate);
      start.setHours(0, 0, 0, 0);
      end = new Date(query.endDate);
      end.setHours(23, 59, 59, 999);
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }

  if (isNaN(start.getTime()) || isNaN(end.getTime())) return undefined;

  return { gte: start, lte: end };
}

/**
 * Oy kaliti "YYYY-MM" — MAHALLIY (Asia/Tashkent) vaqt bo'yicha.
 *
 * Ilgari jarima/oylik oyi `toISOString().slice(0, 7)` bilan, ya'ni UTC
 * bo'yicha olinardi: oyning 1-kuni 00:00–04:59 Toshkent vaqtida kiritilgan
 * jarima O'TGAN oyga tushib qolardi, Oy yopish esa mahalliy oyni ishlatardi —
 * ikkalasi bir-biriga mos kelmasdi. Endi hamma joy shu funksiyadan foydalanadi.
 */
function monthKey(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

/** Kun kaliti "YYYY-MM-DD" — mahalliy vaqt bo'yicha (grafik o'qlari uchun). */
function dayKey(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

module.exports = { getDateRange, monthKey, dayKey };
