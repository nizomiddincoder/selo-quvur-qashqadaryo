// ═══════════════════════════════════════════════════════════════════
//  XARAJAT KATEGORIYALARI — har bir korxona o'z biznesiga moslaydi
//
//  Bir do'kon "Maosh/Transport/Ofis/Marketing/Boshqa" ishlatadi, boshqasi
//  "Ijara/Soliq/Xomashyo/Reklama" kerak. Shuning uchun kategoriyalar
//  qattiq yozilmagan — har kompaniya o'zi qo'shadi/o'zgartiradi/o'chiradi.
//
//  Expense.category — erkin matn (kategoriya KALITI). Shu sababli sxema
//  o'zgarmaydi: bu faqat KO'RINISH/ro'yxat sozlamasi. Config bo'sh yoki
//  buzilgan bo'lsa — standart 5 kategoriya qaytadi (avvalgidek ishlaydi).
// ═══════════════════════════════════════════════════════════════════

const DEFAULT = [
  { key: 'maosh',     label: 'Maosh',     icon: 'fa-user-tie',        color: '#60A5FA' },
  { key: 'transport', label: 'Transport', icon: 'fa-truck-ramp-box',  color: '#FBBF24' },
  { key: 'ofis',      label: 'Ofis',      icon: 'fa-building-user',    color: '#A78BFA' },
  { key: 'marketing', label: 'Marketing', icon: 'fa-bullhorn',        color: '#34D399' },
  { key: 'boshqa',    label: 'Boshqa',    icon: 'fa-receipt',         color: '#94A3B8' },
];

function standart() { return DEFAULT.map(c => ({ ...c })); }

// Ishonchsiz JSON'ni tozalaydi: buzilgan/bo'sh bo'lsa standartga qaytadi.
function oqi(raw) {
  if (!raw) return standart();
  let p;
  try { p = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return standart(); }
  if (!Array.isArray(p) || !p.length) return standart();
  const seen = new Set();
  const out = [];
  for (const c of p.slice(0, 40)) {
    if (!c || typeof c !== 'object') continue;
    const label = String(c.label || '').trim().slice(0, 40);
    if (!label) continue;
    let key = String(c.key || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
    if (!key) key = 'c_' + Math.random().toString(36).slice(2, 8);
    if (seen.has(key)) continue;
    seen.add(key);
    const icon = /^fa-[a-z0-9-]+$/.test(String(c.icon || '')) ? c.icon : 'fa-receipt';
    const color = /^#[0-9a-fA-F]{6}$/.test(String(c.color || '')) ? c.color : '#94A3B8';
    out.push({ key, label, icon, color });
  }
  return out.length ? out : standart();
}

function yoz(input) { return oqi(input); }

// Eski kalitlar (uz/en) yangi kalitga tenglashtiriladi — eski xarajatlar
// filtrda ham to'g'ri chiqishi uchun.
const ALIAS = {
  salary: 'maosh', maosh: 'maosh',
  office: 'ofis', ofis: 'ofis',
  other: 'boshqa', boshqa: 'boshqa',
  transport: 'transport', marketing: 'marketing'
};

module.exports = { DEFAULT, standart, oqi, yoz, ALIAS };
