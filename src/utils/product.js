/**
 * Mahsulot nomi tahlili — nom va miqdor (dona).
 * "Massajor 2ta" → { name: 'Massajor', qty: 2 }. Ilgari bu funksiya faqat
 * Tahlil (dashboard.js) ichida edi va miqdor hech qayerda hisobga
 * olinmasdi (audit F-10): tan narx sdelkaga 1 marta qo'shilardi.
 * Endi Deal.quantity ustuni bor; bu yerdagi tahlil — eski nomlardan
 * miqdorni avtomatik olish va "Mahsulotlar ulushi" uchun nomni tozalash.
 */
const QTY_RE = /(\d+)\s*(?:ta|dona|sht|pcs|штук|шт)\s*$/i;

function parseProduct(productName) {
  if (!productName || typeof productName !== 'string') return { name: "Noma'lum", qty: 1 };
  const match = productName.match(QTY_RE);
  let qty = 1;
  let baseName = productName;
  if (match) {
    qty = parseInt(match[1], 10);
    baseName = productName.substring(0, productName.lastIndexOf(match[0])).trim();
  }
  const normalized = baseName.replace(/\s+/g, ' ').trim() || "Noma'lum";
  return { name: normalized, qty: qty > 0 ? qty : 1 };
}

/** Miqdor — 1..100000 oralig'idagi butun son; berilmasa/noto'g'ri bo'lsa null. */
function togriMiqdor(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 100000) return null;
  return n;
}

module.exports = { parseProduct, togriMiqdor, QTY_RE };
