// ═══════════════════════════════════════════════════════════════════
//  SDELKA FORMASI — MAYDONLAR KATALOGI
//
//  "Yangi sdelka" oynasida qaysi maydonlar ko'rinishini har bir korxona
//  o'zi sozlaydi (Sozlamalar → Sdelka → "Ma'lumot sozlash"). Bu yerdagi
//  katalog — yagona haqiqat manbai: forma HTML'i ham, sozlash oynasi ham,
//  serverdagi majburiylik tekshiruvi ham shu ro'yxatdan kelib chiqadi.
//
//  locked: true — maydonni o'chirib bo'lmaydi. Ularsiz sdelka umuman
//  saqlanmaydi (mahsulot nomi) yoki voronka ishlamaydi (bosqich), shuning
//  uchun sozlash oynasida ular "Doimiy" deb ko'rsatiladi.
//
//  module — maydon faqat shu modul yoqilgan tarifda mavjud (masalan
//  ombor/rang faqat "warehouse" moduli bor tarifda).
// ═══════════════════════════════════════════════════════════════════
// Tarif cheklovi. Demo (multitenant) build'da edition.js yo'q —
// u yerda modul chegarasi ham yo'q, shuning uchun hamma maydon mavjud.
// Shu tufayli fayl uchala tarifda ham, demo'da ham bir xil bo'la oladi.
let edition;
try { edition = require('./edition'); } catch (e) { edition = { hasModule: () => true }; }

const GROUPS = [
  {
    key: 'client',
    label: "Mijoz ma'lumotlari",
    icon: 'fa-user',
    fields: [
      { key: 'contactName',   label: 'Mijoz ismi',    icon: 'fa-user-tag', locked: true },
      { key: 'contactPhone',  label: '1-chi Telefon',  icon: 'fa-phone' },
      { key: 'contactPhone2', label: '2-chi Telefon',  icon: 'fa-phone-alt' },
      { key: 'city',          label: 'Shahri',         icon: 'fa-city' },
      { key: 'address',       label: 'Manzil',         icon: 'fa-location-dot' },
      { key: 'email',         label: 'Email',          icon: 'fa-envelope' }
    ]
  },
  {
    key: 'details',
    label: 'Sdelka tafsilotlari',
    icon: 'fa-box',
    fields: [
      { key: 'warehouse',    label: 'Ombor (Sklad)',  icon: 'fa-warehouse', module: 'warehouse' },
      { key: 'productName',  label: 'Mahsulot nomi',  icon: 'fa-tag', locked: true },
      { key: 'productColor', label: 'Mahsulot rangi', icon: 'fa-palette',   module: 'warehouse' },
      { key: 'amount',       label: 'Summa (UZS)',    icon: 'fa-coins' },
      { key: 'paidAmount',   label: "To'langan (UZS)", icon: 'fa-hand-holding-dollar' }
    ]
  },
  {
    key: 'extra',
    label: "Qo'shimcha maydonlar",
    icon: 'fa-sliders',
    fields: [
      { key: 'stageId',   label: 'Bosqich',        icon: 'fa-layer-group', locked: true },
      { key: 'createdAt', label: 'Sdelka sanasi',  icon: 'fa-calendar' },
      { key: 'source',    label: 'Sdelka manbasi', icon: 'fa-bullhorn' },
      { key: 'notes',     label: 'Izoh',           icon: 'fa-comment-dots' }
    ]
  }
];

// Tarifda mavjud bo'lmagan modulning maydonlari umuman ko'rsatilmaydi —
// mijoz o'chirib-yoqib ham ularni chiqara olmasligi kerak.
function katalog() {
  return GROUPS.map(g => ({
    ...g,
    fields: g.fields.filter(f => !f.module || edition.hasModule(f.module))
  })).filter(g => g.fields.length);
}

function barchaKalitlar() {
  return katalog().flatMap(g => g.fields.map(f => f.key));
}

function maydonTop(key) {
  for (const g of GROUPS) {
    const f = g.fields.find(x => x.key === key);
    if (f) return f;
  }
  return null;
}

// ═══ KORXONA O'ZI QO'SHADIGAN MAYDONLAR ═══════════════════════════
//
// Bizning maydonlarimiz — NAMUNA. Har bir korxona o'z ishiga qarab
// ularning nomini o'zgartiradi ("Mahsulot nomi" → "Xizmat turi") yoki
// "Qo'lda kiritish" orqali butunlay yangisini qo'shadi.
//
// Atigi BESH tur bor. Yigirma xil tur do'kon egasini chalkashtiradi,
// besh tur esa amaliy ehtiyojning deyarli hammasini qoplaydi.
const MAYDON_TURLARI = {
  text:   { label: 'Matn',            izoh: 'Ixtiyoriy yozuv' },
  number: { label: 'Raqam',           izoh: 'Faqat son' },
  date:   { label: 'Sana',            izoh: 'Kalendardan tanlanadi' },
  select: { label: "Ro'yxat",         izoh: 'Tayyor variantlardan biri' },
  bool:   { label: "Ha / Yo'q",       izoh: 'Belgilanadi yoki yo\'q' }
};

// Qo'lda qo'shilgan maydon kalitini yasaymiz. "c_" prefiksi bizning
// standart maydonlarimiz bilan hech qachon to'qnashmasligini kafolatlaydi.
function yangiKalit() {
  return 'c_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
}

// Bitta qo'lda kiritilgan maydonni tozalaydi (ishonchsiz kirimdan).
function maydonniTozala(m) {
  if (!m || typeof m !== 'object') return null;
  const label = String(m.label || '').trim().slice(0, 60);
  if (!label) return null;
  const type = MAYDON_TURLARI[m.type] ? m.type : 'text';
  const key = (typeof m.key === 'string' && /^c_[a-z0-9]{4,20}$/.test(m.key)) ? m.key : yangiKalit();
  const out = { key, label, type, required: m.required === true };
  // Lead-formadan avtomatik yaratilgan maydon: qaysi savoldan kelgani saqlanadi
  if (m.from === 'lead') {
    out.from = 'lead';
    if (typeof m.q === 'string' && m.q.trim()) out.q = m.q.trim().slice(0, 200);
  }
  if (type === 'select') {
    out.options = (Array.isArray(m.options) ? m.options : [])
      .map(o => String(o || '').trim().slice(0, 40))
      .filter(Boolean).slice(0, 30);
    if (!out.options.length) out.options = ['—'];
  }
  return out;
}

// Standart holat: sozlanmagan yangi kompaniyada shakl minimal
// ko'rinadi — faqat asosiy maydonlar (ism, telefon, manzil) va
// qulflangan maydonlar. Qolgan hammasi "Ma'lumot sozlash" orqali
// qo'lda yoqiladi — bu ko'p modulli tarifda o'nlab maydon birdan
// chiqib, formani chalkashtirib yubormasligi uchun.
//
// Sozlama faqat maydon darajasida saqlanadi. Guruh sarlavhasidagi
// kalit — brauzerdagi qulaylik (guruhning hamma maydonini birdan yoqib
// -o'chirish); alohida "guruh o'chdi" holati saqlanmaydi, chunki ichida
// qulflangan maydoni bor guruhni baribir yashirib bo'lmaydi va bu ikki
// qoida bir-biriga zid tushardi.
//
// "Summa" standart holatda YOQILGAN: usiz sdelka pulsiz saqlanadi va
// tushum, KPI, oy yakuni (Tarix) hisobotlari nol chiqadi.
const BOSHLANGICH_KORINADIGAN = new Set(['contactName', 'contactPhone', 'address', 'productName', 'amount', 'stageId']);

function standart() {
  const cfg = { fields: {}, labels: {}, custom: [] };
  for (const g of katalog()) for (const f of g.fields) cfg.fields[f.key] = f.locked === true || BOSHLANGICH_KORINADIGAN.has(f.key);
  cfg.layout = tartibStandart(cfg.custom);
  cfg.leads = { auto: true, map: {} };
  return cfg;
}

// ═══ LEAD-FORMA SAVOLLARI → SDELKA MAYDONLARI ═════════════════════
// Target (Meta), Yuboraman, Make, sayt formasidan kelgan har bir savol
// sdelkaning qaysi maydoniga yozilishi shu yerda saqlanadi:
//   leads = { auto: true,                        // yangi savol kelsa — maydon o'zi yaratiladi
//             map: { "<savol kaliti>": { q: "asl savol", t: "<maqsad>", since: "ISO sana" } } }
// Maqsad (t): qo'lda/avtomatik maydon (c_xxxx), standart maydon (LEAD_STD),
// '-' — yozilmasin, '' — hali biriktirilmagan (javob savol nomi bilan saqlanadi).
// Savol kaliti — matnning faqat harf/raqamlari: "Biznesingiz qanday sohada?"
// va "biznesingiz_qanday_sohada" bitta savol hisoblanadi.
// Qo'lda + avtomatik qo'shiladigan maydonlar soni chegarasi (cardConfig.CUSTOM_MAX bilan bir xil)
const CUSTOM_MAX = 25;
const LEAD_STD = ['city', 'address', 'email', 'productName', 'amount', 'notes'];
const LEAD_MAP_MAX = 300;

function savolKaliti(q) {
  return String(q == null ? '' : q).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 120);
}

function leadsTozala(raw, custom) {
  const out = { auto: true, map: {} };
  if (!raw || typeof raw !== 'object') return out;
  if (raw.auto === false) out.auto = false;
  const cKeys = new Set((custom || []).map(m => m.key));
  const src = raw.map && typeof raw.map === 'object' ? raw.map : {};
  let n = 0;
  for (const [k0, e] of Object.entries(src)) {
    if (n >= LEAD_MAP_MAX) break;
    const k = savolKaliti(k0);
    if (!k || !e || typeof e !== 'object' || Object.prototype.hasOwnProperty.call(out.map, k)) continue;
    let t = typeof e.t === 'string' ? e.t : '';
    // O'chirilgan maydonga ishora qolsa — biriktirilmagan holatga qaytadi
    if (!(t === '' || t === '-' || LEAD_STD.includes(t) || cKeys.has(t))) t = '';
    const q = String(e.q || k0).trim().slice(0, 200);
    const since = typeof e.since === 'string' && !isNaN(Date.parse(e.since)) ? e.since : null;
    out.map[k] = since ? { q, t, since } : { q, t };
    n++;
  }
  return out;
}

// ═══ TARTIB (LAYOUT) ══════════════════════════════════════════════
// Korxona maydonlar va bo'limlar tartibini o'zi belgilaydi: maydonni
// bo'lim ichida yuqoriga/pastga, boshqa bo'limga (masalan "Tarif"ni
// "Mijoz ismi"dan keyin) ko'chiradi, bo'limlarni almashtiradi.
//   layout = { groups: ['client','details','extra'],
//              fields: { client: ['contactName', ...], details: [...], extra: [...] } }
// Qo'lda qo'shilgan maydonlar ham shu ro'yxatda (standart joyi — "Izoh"dan oldin).

function tartibStandart(custom) {
  const groups = katalog().map(g => g.key);
  const fields = {};
  for (const g of katalog()) fields[g.key] = g.fields.map(f => f.key);
  const cKeys = (custom || []).map(m => m.key);
  if (cKeys.length) {
    const ex = fields.extra || (fields[groups[groups.length - 1]]);
    const at = ex.indexOf('notes');
    ex.splice(at < 0 ? ex.length : at, 0, ...cKeys);
  }
  return { groups, fields };
}

/** Ishonchsiz tartibni tozalaydi: notanish kalit tashlanadi, har maydon bir marta, yetishmagani standart joyiga. */
function tartibniTozala(raw, custom) {
  const def = tartibStandart(custom);
  if (!raw || typeof raw !== 'object') return def;
  const known = new Set(def.groups);
  const groups = [];
  for (const g of Array.isArray(raw.groups) ? raw.groups : []) {
    if (known.has(g) && !groups.includes(g)) groups.push(g);
  }
  for (const g of def.groups) if (!groups.includes(g)) groups.push(g);

  // Map: '__proto__' kabi kalit oddiy obyektda "bor" bo'lib chiqardi
  const homeOf = new Map();
  for (const g of def.groups) for (const k of def.fields[g]) homeOf.set(k, g);
  const fields = {};
  const seen = new Set();
  for (const g of groups) {
    fields[g] = [];
    const src = raw.fields && Array.isArray(raw.fields[g]) ? raw.fields[g] : [];
    for (const k of src) {
      if (typeof k !== 'string' || !homeOf.has(k) || seen.has(k)) continue;
      seen.add(k); fields[g].push(k);
    }
  }
  // Ro'yxatda yo'q maydon (yangi qo'shilgan yoki eski sozlama) — o'z
  // bo'limining oxiriga (foydalanuvchi qo'ygan tartib buzilmasin)
  for (const g of def.groups) {
    for (const k of def.fields[g]) {
      if (seen.has(k)) continue;
      seen.add(k);
      fields[g].push(k);
    }
  }
  return { groups, fields };
}

// Bazadagi JSON matnini ishonchsiz deb qaraymiz: buzilgan bo'lsa yoki
// notanish kalitlar bo'lsa — standartga qaytamiz, hech qachon yiqilmaymiz.
function oqi(raw) {
  const cfg = standart();
  if (!raw) return cfg;
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return cfg; }
  if (!parsed || typeof parsed !== 'object') return cfg;
  if (parsed.fields && typeof parsed.fields === 'object') {
    for (const k of Object.keys(cfg.fields)) {
      if (k in parsed.fields) cfg.fields[k] = parsed.fields[k] !== false;
    }
  }
  // Qayta nomlangan yorliqlar — faqat bizga tanish maydonlar uchun.
  if (parsed.labels && typeof parsed.labels === 'object') {
    for (const k of Object.keys(cfg.fields)) {
      const v = parsed.labels[k];
      if (typeof v === 'string' && v.trim()) cfg.labels[k] = v.trim().slice(0, 60);
    }
  }
  // Qo'lda qo'shilgan maydonlar.
  if (Array.isArray(parsed.custom)) {
    const korilgan = new Set();
    for (const m of parsed.custom.slice(0, CUSTOM_MAX)) {
      const t = maydonniTozala(m);
      if (t && !korilgan.has(t.key)) { korilgan.add(t.key); cfg.custom.push(t); }
    }
  }
  // Qulflangan maydon hech qanday holatda o'chib qolmaydi — bazaga qo'lda
  // yoki eski versiyadan false yozilgan bo'lsa ham majburan yoqamiz.
  for (const g of katalog()) for (const f of g.fields) if (f.locked) cfg.fields[f.key] = true;
  cfg.layout = tartibniTozala(parsed.layout, cfg.custom);
  cfg.leads = leadsTozala(parsed.leads, cfg.custom);
  return cfg;
}

function yoz(input) {
  const cfg = standart();
  const src = input && typeof input === 'object' ? input : {};
  const fields = src.fields && typeof src.fields === 'object' ? src.fields : {};
  const labels = src.labels && typeof src.labels === 'object' ? src.labels : {};
  for (const g of katalog()) {
    for (const f of g.fields) {
      if (f.key in fields) cfg.fields[f.key] = fields[f.key] !== false;
      if (f.locked) cfg.fields[f.key] = true;
      // Yorliq faqat bo'sh bo'lmasa saqlanadi; bo'sh bo'lsa standart nom qaytadi.
      const yorliq = labels[f.key];
      if (typeof yorliq === 'string' && yorliq.trim() && yorliq.trim() !== f.label) {
        cfg.labels[f.key] = yorliq.trim().slice(0, 60);
      }
    }
  }
  if (Array.isArray(src.custom)) {
    const korilgan = new Set();
    for (const m of src.custom.slice(0, CUSTOM_MAX)) {
      const t = maydonniTozala(m);
      if (t && !korilgan.has(t.key)) { korilgan.add(t.key); cfg.custom.push(t); }
    }
  }
  cfg.layout = tartibniTozala(src.layout, cfg.custom);
  cfg.leads = leadsTozala(src.leads, cfg.custom);
  return cfg;
}

// Sdelka bilan kelgan qo'lda kiritilgan qiymatlarni sozlamaga solishtirib
// tozalaydi: tur bo'yicha qiymat to'g'rilanadi. Sozlamada yo'q kalitlar
// (lead-forma savol-javoblari) cheklangan holda saqlanadi — pastga qarang.
function qiymatlarniTozala(cfg, kirim) {
  const out = {};
  if (!kirim || typeof kirim !== 'object') return out;
  for (const m of (cfg.custom || [])) {
    if (!(m.key in kirim)) continue;
    const v = kirim[m.key];
    if (v === null || v === undefined || v === '') continue;
    if (m.type === 'number') { const n = Number(v); if (Number.isFinite(n)) out[m.key] = n; }
    else if (m.type === 'bool') out[m.key] = v === true || v === 'true' || v === 1 || v === '1';
    else if (m.type === 'select') { const sv = String(v); if ((m.options || []).includes(sv)) out[m.key] = sv; }
    else out[m.key] = String(v).slice(0, 500);
  }
  // Sozlamada e'lon qilinmagan, lekin lead-forma (Meta/universal webhook)
  // orqali kelgan savol-javoblar ham saqlanadi. Cheklovlar: prototip
  // kalitlari rad etiladi, kalit 100 belgi, dinamik kalitlar soni 50 ta,
  // qiymat 500 belgi.
  const TAQIQLANGAN = new Set(['__proto__', 'constructor', 'prototype']);
  let dinamik = 0;
  for (const [k, v] of Object.entries(kirim)) {
    if (dinamik >= 50) break;
    if (TAQIQLANGAN.has(k) || k.length > 100) continue;
    if (Object.prototype.hasOwnProperty.call(out, k)) continue;
    if (v === null || v === undefined || v === '') continue;
    out[k] = typeof v === 'object' ? JSON.stringify(v).slice(0, 500) : String(v).slice(0, 500);
    dinamik++;
  }
  return out;
}

// Majburiy deb belgilangan qo'lda kiritilgan maydon to'ldirilganmi?
function majburiylarniTekshir(cfg, qiymatlar) {
  for (const m of (cfg.custom || [])) {
    if (!m.required) continue;
    const v = qiymatlar ? qiymatlar[m.key] : undefined;
    const bosh = v === undefined || v === null || v === '' || (m.type === 'bool' && v === false);
    if (bosh) return `"${m.label}" to'ldirilishi majburiy`;
  }
  return null;
}

// Maydon formada ko'rinadimi?
function korinadi(cfg, key) {
  const f = maydonTop(key);
  if (!f) return true;                                        // katalogda yo'q (masalan deadline) — tegmaymiz
  if (f.module && !edition.hasModule(f.module)) return false;  // tarifda yo'q
  if (f.locked) return true;
  return !(cfg && cfg.fields && cfg.fields[key] === false);
}

module.exports = { GROUPS, MAYDON_TURLARI, katalog, barchaKalitlar, standart, oqi, yoz, korinadi, tartibStandart, tartibniTozala,
                   qiymatlarniTozala, majburiylarniTekshir, yangiKalit, savolKaliti, leadsTozala, LEAD_STD, CUSTOM_MAX };
