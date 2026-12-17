'use strict';

/**
 * cardConfig — kanban kartochkasi ustida QAYSI ma'lumotlar ko'rinishini
 * kompaniya o'zi tanlaydi (Sdelkalar → Sozlash → "Tashqi kartochka").
 *
 * Har bir maydon: ko'rsatiladimi (true/false). Buzilgan/bo'sh config bo'lsa —
 * standart (asosiy maydonlar yoniq) qaytadi, hech qachon yiqilmaydi.
 *
 * Standart maydonlar quyida (MAYDONLAR). Bundan tashqari korxona "Sdelka
 * ichi"da qo'lda qo'shgan maydonlar (kaliti c_xxxx, dealFields.js) ham
 * kartochkaga chiqarilishi mumkin — ular standartda o'chiq.
 */

// Kartada ko'rsatilishi mumkin bo'lgan standart maydonlar (yagona manba).
// group — sozlash oynasidagi guruh sarlavhasi.
const MAYDONLAR = [
  { key: 'product',    label: 'Mahsulot nomi',     icon: 'fa-box',          group: 'asosiy' },
  { key: 'clientName', label: 'Mijoz ismi',        icon: 'fa-user',         group: 'asosiy' },
  { key: 'phone',      label: 'Telefon raqami',    icon: 'fa-phone-alt',    group: 'asosiy' },
  { key: 'phone2',     label: '2-telefon',         icon: 'fa-phone-volume', group: 'asosiy' },
  { key: 'city',       label: 'Hudud / shahar',    icon: 'fa-map-marker-alt', group: 'asosiy' },
  { key: 'amount',     label: 'Summa',             icon: 'fa-money-bill',   group: 'pul' },
  { key: 'source',     label: 'Manba',             icon: 'fa-bullhorn',     group: 'ish' },
  { key: 'manager',    label: 'Mas\'ul menejer',   icon: 'fa-user-tie',     group: 'ish' },
  { key: 'nextTask',   label: 'Keyingi vazifa',    icon: 'fa-calendar-check', group: 'ish' },
  { key: 'tags',       label: 'Teglar',            icon: 'fa-hashtag',      group: 'ish' },
  { key: 'date',       label: 'Yaratilgan sana',   icon: 'fa-clock',        group: 'ish' }
];

const GURUHLAR = [
  { key: 'asosiy', label: 'Mijoz va mahsulot' },
  { key: 'pul',    label: 'Pul' },
  { key: 'ish',    label: 'Ish jarayoni' }
];

// Standartda yoniq maydonlar (hozirgi kartaga mos — hech narsa buzilmaydi).
const BOSHLANGICH = new Set(['clientName', 'phone', 'phone2', 'city', 'product', 'date', 'amount', 'nextTask', 'tags']);

// Qo'lda qo'shilgan maydon kaliti (dealFields.js → maydonniTozala bilan bir xil qoida)
const CUSTOM_KEY = /^c_[a-z0-9]{4,20}$/;
const CUSTOM_MAX = 25;

function standart() {
  const cfg = { fields: {} };
  for (const m of MAYDONLAR) cfg.fields[m.key] = BOSHLANGICH.has(m.key);
  return cfg;
}

function oqi(raw) {
  const cfg = standart();
  if (!raw) return cfg;
  let o;
  try { o = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return cfg; }
  if (!o || typeof o !== 'object') return cfg;
  const src = (o.fields && typeof o.fields === 'object') ? o.fields : o;
  for (const m of MAYDONLAR) {
    if (typeof src[m.key] === 'boolean') cfg.fields[m.key] = src[m.key];
  }
  // Qo'lda qo'shilgan maydonlar: faqat to'g'ri kalit, faqat boolean, ko'pi bilan 25 ta
  let n = 0;
  for (const k of Object.keys(src)) {
    if (n >= CUSTOM_MAX) break;
    if (!CUSTOM_KEY.test(k) || typeof src[k] !== 'boolean') continue;
    cfg.fields[k] = src[k];
    n++;
  }
  return cfg;
}

function yoz(input) { return oqi(input); }

function katalog() { return MAYDONLAR.map(m => ({ ...m })); }

function guruhlar() { return GURUHLAR.map(g => ({ ...g })); }

module.exports = { standart, oqi, yoz, katalog, guruhlar, MAYDONLAR };
