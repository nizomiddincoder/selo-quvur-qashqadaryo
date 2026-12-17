/**
 * SDELKA TARIFI — mijoz qaysi tarifni oladi (faqat NOM, narx yo'q).
 *
 * Sdelka kartochkasida "Summa"dan oldin tanlanadi. Narx tarifga
 * bog'lanmagan: kelishuvga qarab Summa alohida kiritiladi ("Individual"
 * esa umuman shablonsiz).
 *
 * Bu ro'yxat — YAGONA manba: kartochkadagi tanlov, serverdagi tekshiruv
 * va Tarix (oy yakuni) hisobotidagi kesim shu yerdan o'qiydi. Tarif
 * qo'shish/nomini o'zgartirish = faqat shu faylni o'zgartirish. Kalitni
 * (key) o'zgartirmang — bazadagi eski sdelkalar shu kalit bilan saqlangan.
 *
 * Modul: 'tariffs' (src/config/edition.js) — hozircha faqat 'selo' tarifida.
 */
const TARIFFS = Object.freeze([
  Object.freeze({ key: 'selo1', label: 'Selo 1' }),
  Object.freeze({ key: 'selo2', label: 'Selo 2' }),
  Object.freeze({ key: 'selo3', label: 'Selo 3' }),
  Object.freeze({ key: 'individual', label: 'Individual' })
]);

const BY_KEY = new Map(TARIFFS.map(t => [t.key, t]));

function isTariff(key) {
  return typeof key === 'string' && BY_KEY.has(key);
}

function labelOf(key) {
  const t = BY_KEY.get(key);
  return t ? t.label : null;
}

/**
 * Kiruvchi qiymatni tekshiradi.
 * @returns {{ok: true, value: string|null} | {ok: false, message: string}}
 *   '' / null — tarif olib tashlanadi (null).
 */
function parse(input) {
  if (input === null || input === '') return { ok: true, value: null };
  if (isTariff(input)) return { ok: true, value: input };
  return { ok: false, message: `Tarif noto'g'ri. Tanlash mumkin: ${TARIFFS.map(t => t.label).join(', ')}` };
}

module.exports = { TARIFFS, isTariff, labelOf, parse };
