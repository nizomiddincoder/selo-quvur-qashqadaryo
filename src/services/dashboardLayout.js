/**
 * TAHLIL SAHIFASI JOYLASHUVI (vidjetlar)
 * ═══════════════════════════════════════════════════════════════
 * Ikki daraja (HubSpot / Bitrix24 / Pipedrive kabi):
 *   1) Kompaniya standarti — CompanySettings.dashboardLayout. Faqat admin
 *      o'zgartiradi; yangi xodim va "Standartga qaytarish" shuni ko'radi.
 *   2) Shaxsiy joylashuv — User.dashboardLayout. Har bir xodim (operator
 *      ham) o'z sahifasini o'zi sozlaydi; boshqalarga ta'sir qilmaydi.
 *
 * Saqlanadigan shakl (JSON):
 *   { "<vidjetKaliti>": { visible, size, order, label, color },
 *     "__leadStatusStages": { hidden: [bosqichId, ...] },
 *     "__leadSources": { hidden: ['office', 'boshqa', ...] } }
 *
 * Mijozdan kelgan JSON hech qachon o'z holicha saqlanmaydi — sanitize()
 * faqat ma'lum maydonlarni, ruxsat etilgan qiymatlarda qoldiradi.
 */

const LEAD_STAGES_KEY = '__leadStatusStages';
// "Kelgan leadlar manbasi" bo'limida yashirilgan kanallar (kalitlar ro'yxati)
const LEAD_SOURCES_KEY = '__leadSources';
const SOURCE_KEY_RE = /^[a-z]{2,20}$/;
const MAX_SOURCES = 30;
const SIZES = new Set(['sm', 'md', 'lg', 'full', 'half']);
// Vidjet rangi — faqat tayyor palitradan (erkin CSS qiymati saqlanmaydi).
// Ro'yxat views/partials/dashboardWidgets.ejs dagi DW_COLORS bilan bir xil.
const COLORS = new Set(['blue', 'green', 'purple', 'orange', 'red', 'teal', 'pink', 'slate']);
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,60}$/;
const MAX_WIDGETS = 80;
const MAX_LABEL = 40;
const MAX_STAGES = 500;

function cleanLabel(v) {
  if (typeof v !== 'string') return '';
  // O'zbekcha tutuq belgisi (o', g', so'rov) yo'qolmasin — xavfsiz ʼ ga
  // almashtiriladi; HTML'ga xavfli belgilar olib tashlanadi.
  return v.replace(/['‘’`]/g, '\u02BC').replace(/[<>"]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
}

/** Noma'lum/xavfli maydonlarni tashlab, faqat to'g'ri qiymatlarni qoldiradi. */
function sanitize(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  let n = 0;
  for (const [key, raw] of Object.entries(input)) {
    if (key === LEAD_STAGES_KEY) {
      const list = raw && Array.isArray(raw.hidden) ? raw.hidden : [];
      const ids = [...new Set(list.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, MAX_STAGES);
      out[LEAD_STAGES_KEY] = { hidden: ids };
      continue;
    }
    if (key === LEAD_SOURCES_KEY) {
      const list = raw && Array.isArray(raw.hidden) ? raw.hidden : [];
      out[LEAD_SOURCES_KEY] = { hidden: [...new Set(list.filter(x => typeof x === 'string' && SOURCE_KEY_RE.test(x)))].slice(0, MAX_SOURCES) };
      continue;
    }
    if (!KEY_RE.test(key) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (++n > MAX_WIDGETS) break;
    const w = {};
    if (typeof raw.visible === 'boolean') w.visible = raw.visible;
    if (SIZES.has(raw.size)) w.size = raw.size;
    const order = Number(raw.order);
    if (Number.isInteger(order) && order >= 0 && order <= 999) w.order = order;
    const label = cleanLabel(raw.label);
    if (label) w.label = label;
    if (COLORS.has(raw.color)) w.color = raw.color;
    out[key] = w;
  }
  return out;
}

function parse(json) {
  if (!json) return null;
  try { const v = JSON.parse(json); return (v && typeof v === 'object' && !Array.isArray(v)) ? sanitize(v) : null; }
  catch (_) { return null; }
}

/**
 * Amaldagi joylashuv: shaxsiy bo'lsa — u (to'liq surat sifatida saqlanadi),
 * bo'lmasa — kompaniya standarti. Ikkalasi ham yo'q bo'lsa {} — sahifa
 * o'zining standart tartibini ko'rsatadi.
 */
function effective(company, personal) {
  if (personal) return { widgets: personal, source: 'personal' };
  if (company) return { widgets: company, source: 'company' };
  return { widgets: {}, source: 'default' };
}

module.exports = { sanitize, parse, effective, LEAD_STAGES_KEY, LEAD_SOURCES_KEY, MAX_LABEL, COLORS };
