// QUVUR moduli: umumiy yordamchilar. Sanalar 'YYYY-MM-DD' matn (Toshkent kuni); DB'da @db.Date.
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

class PipeError extends Error {
  constructor(message, status = 400, details) {
    super(message);
    this.status = status;
    this.details = details;
    this.expose = true;
  }
}

function num(v, field = 'qiymat', { min = null, allowZero = true } = {}) {
  const n = Number(typeof v === 'string' ? v.replace(/\s/g, '').replace(',', '.') : v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n)) throw new PipeError(`${field} raqam bo'lishi kerak`);
  if (min !== null && n < min) throw new PipeError(`${field} ${min} dan kichik bo'lmasligi kerak`);
  if (!allowZero && n === 0) throw new PipeError(`${field} 0 bo'lmasligi kerak`);
  return n;
}
const optNum = (v, field, opts) => (v === '' || v === null || v === undefined ? null : num(v, field, opts));

function str(v, field = 'qiymat', { required = true } = {}) {
  const s = v === null || v === undefined ? '' : String(v).trim();
  if (required && !s) throw new PipeError(`${field} kiritilishi shart`);
  return s || null;
}

const pad = (n) => String(n).padStart(2, '0');
const TZ = 'Asia/Tashkent';
// Toshkent kuni (server qaysi zonada bo'lmasin)
const ymd = (d = new Date()) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });

function day(v, field = 'sana') {
  if (v === undefined || v === null || v === '') return ymd();
  if (v instanceof Date) { if (isNaN(v)) throw new PipeError(`${field} noto'g'ri`); return ymd(v); }
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z'))) throw new PipeError(`${field} noto'g'ri (YYYY-MM-DD)`);
  return s;
}
const asDate = (s) => new Date(s + 'T00:00:00Z'); // @db.Date uchun
const dateStr = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
function addDays(s, n) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const fmtMoney = (n) => Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

function normPhone(p) {
  if (!p) return null;
  let d = String(p).replace(/\D/g, '');
  if (d.length === 9) d = '998' + d;
  return d.length >= 11 ? d : null;
}

module.exports = { round2, round3, PipeError, num, optNum, str, pad, ymd, day, asDate, dateStr, addDays, fmtMoney, normPhone, TZ };
