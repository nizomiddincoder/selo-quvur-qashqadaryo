// ═══════════════════════════════════════════════════════════════════
//  OMBOR SOZLAMASI — har bir korxona o'z biznesiga moslaydi
//
//  Bir do'kon kiyim sotadi (rang/o'lcham), boshqasi elektronika (model),
//  yana biri oziq-ovqat (kg). Ombor rejimi shu sozlamadan olinadi va
//  BUTUN TIZIMDA bir xil ishlaydi (ombor sahifasi, sdelka formasi,
//  sdelka kartochkasi, zaxira yechish):
//
//   • variantEnabled=false (Oziq-ovqat, Umumiy) — variant umuman yo'q:
//     zaxira faqat mahsulot × ombor bo'yicha ('oddiy' qatori), formalarda
//     rang/variant maydoni ko'rinmaydi, sotuvda variant hisobga olinmaydi
//     (src/services/warehouseStockService.js).
//   • variantKind — variantning MA'NOSI: 'color' bo'lsa rang nuqtasi
//     chiziladi; 'size'/'model'/'custom' bo'lsa oddiy yorliq (ilgari
//     "Model" tanlangan korxonada ham rangli doirachalar chiqardi).
//
//  Rejim almashtirilganda eski variant qiymatlari (masalan "qora")
//  bazada qoladi — ularni birlashtirish src/services/warehouseVariants.js
//  orqali, foydalanuvchi tasdig'i bilan bajariladi.
//
//  Config bo'sh yoki buzilgan bo'lsa — standart (Rang / dona / ≤2).
// ═══════════════════════════════════════════════════════════════════

// Tayyor presetlar — biznes turini tanlasa, maqbul standart qo'yiladi.
const PRESETS = {
  rang:      { label: "Rang bo'yicha",    hint: 'Kiyim, aksessuar, mebel',  icon: 'fa-palette',        kind: 'color', variantEnabled: true,  variantLabel: 'Rang',    unit: 'dona' },
  olcham:    { label: "O'lcham bo'yicha", hint: 'Poyabzal, kiyim',          icon: 'fa-ruler',          kind: 'size',  variantEnabled: true,  variantLabel: "O'lcham", unit: 'dona' },
  model:     { label: "Model bo'yicha",   hint: 'Elektronika, texnika',     icon: 'fa-microchip',      kind: 'model', variantEnabled: true,  variantLabel: 'Model',   unit: 'dona' },
  oziqovqat: { label: 'Oziq-ovqat',       hint: "Vazn yoki hajm (kg, litr)", icon: 'fa-weight-scale',  kind: 'none',  variantEnabled: false, variantLabel: 'Variant', unit: 'kg' },
  umumiy:    { label: 'Umumiy',           hint: 'Variantsiz, oddiy tovar',  icon: 'fa-box',            kind: 'none',  variantEnabled: false, variantLabel: 'Variant', unit: 'dona' },
};

const KINDS = ['color', 'size', 'model', 'custom', 'none'];

// Tavsiya etiladigan birliklar (korxona o'zi boshqasini ham yozishi mumkin).
const UNITS = ['dona', 'kg', 'litr', 'metr', 'quti', "to'plam", 'rulon', 'pachka'];

function standart() {
  return {
    variantEnabled: true,   // variant (rang/o'lcham/model) o'lchovi ishlatiladimi
    variantLabel: 'Rang',   // shu o'lchovning ko'rinadigan nomi
    variantKind: 'color',   // variant ma'nosi (rang nuqtasi faqat 'color'da)
    unit: 'dona',           // o'lchov birligi
    lowStockThreshold: 2,   // shu qiymat va undan kam bo'lsa "kam qolgan"
    preset: 'rang',         // tanlangan preset
  };
}

function kindFromLabel(label) {
  const l = String(label || '').toLowerCase();
  if (/^rang/.test(l)) return 'color';
  if (/o.?lcham|razmer|size/.test(l)) return 'size';
  if (/model/.test(l)) return 'model';
  return 'custom';
}

// Bazadagi JSON matnini ishonchsiz deb qaraymiz: buzilgan yoki notanish
// bo'lsa — standartga qaytamiz, hech qachon yiqilmaymiz.
function oqi(raw) {
  const cfg = standart();
  if (!raw) return cfg;
  let p;
  try { p = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return cfg; }
  if (!p || typeof p !== 'object') return cfg;
  if (typeof p.preset === 'string' && PRESETS[p.preset]) cfg.preset = p.preset;
  else if (p.preset === 'custom') cfg.preset = 'custom';
  if (typeof p.variantEnabled === 'boolean') cfg.variantEnabled = p.variantEnabled;
  if (typeof p.variantLabel === 'string' && p.variantLabel.trim()) cfg.variantLabel = p.variantLabel.trim().slice(0, 24);
  if (typeof p.unit === 'string' && p.unit.trim()) cfg.unit = p.unit.trim().slice(0, 16);
  if (Number.isFinite(Number(p.lowStockThreshold))) {
    cfg.lowStockThreshold = Math.max(0, Math.min(100000, Math.floor(Number(p.lowStockThreshold))));
  }
  // Variant ma'nosi: aniq berilgan bo'lsa o'sha; preset aniq va nomi presetnikiga
  // mos bo'lsa — presetdan; aks holda (eski sozlama yoki o'z nomi) — nomdan.
  const pr = (typeof p.preset === 'string' && PRESETS[p.preset]) ? PRESETS[p.preset] : null;
  if (typeof p.variantKind === 'string' && KINDS.includes(p.variantKind)) cfg.variantKind = p.variantKind;
  else if (pr && (!pr.variantEnabled || pr.variantLabel.toLowerCase() === cfg.variantLabel.toLowerCase())) cfg.variantKind = pr.kind;
  else cfg.variantKind = kindFromLabel(cfg.variantLabel);
  if (!cfg.variantEnabled) cfg.variantKind = 'none';
  else if (cfg.variantKind === 'none') cfg.variantKind = 'custom';
  return cfg;
}

// Yozishda ham xuddi shu tozalash — notanish maydonlar tashlanadi.
function yoz(input) { return oqi(input); }

/** Variant qiymatini rejimga moslaydi: variantsiz rejimda har doim 'oddiy'. */
function variantOf(cfg, color) {
  if (!cfg || cfg.variantEnabled === false) return 'oddiy';
  const c = typeof color === 'string' ? color.trim().slice(0, 60) : '';
  return c || 'oddiy';
}

module.exports = { PRESETS, KINDS, UNITS, standart, oqi, yoz, variantOf };
