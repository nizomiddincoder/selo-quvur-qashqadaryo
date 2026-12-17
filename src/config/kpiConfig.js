// ═══════════════════════════════════════════════════════════════════
//  OYLIK / KPI SOZLAMASI — har bir korxona o'ziga moslaydi
//
//  Ikki narsa qattiq yozilgan edi:
//   1) Har yutilgan sdelka uchun KPI stavkasi — qat'iy 120 000 so'm;
//   2) Komponent nomlari (Oylik/KPI/Bonus/Avans/Jarima/Qoldiq).
//  Endi ikkalasi ham shu sozlamadan olinadi. Config bo'sh/buzilgan
//  bo'lsa — standart qaytadi (avvalgidek 120 000 va o'sha nomlar).
//
//  MUHIM: bu faqat STAVKA + YORLIQ. Har menejerning saqlangan pul
//  qiymatlariga (baseSalary/kpiBonus/bonus/advance/jarima) tegmaydi.
// ═══════════════════════════════════════════════════════════════════

const DEFAULT = {
  perDeal: 120000, // har yutilgan sdelka uchun avtomatik KPI (so'm)
  labels: {
    base:   'Oylik (Asosiy)',
    kpi:    'KPI',
    bonus:  'Bonus',
    avans:  'Avans',
    jarima: 'Jarima',
    qoldiq: "Qoldiq (Jami To'lov)"
  }
};

function standart() {
  return { perDeal: DEFAULT.perDeal, labels: { ...DEFAULT.labels } };
}

function oqi(raw) {
  const cfg = standart();
  if (!raw) return cfg;
  let p;
  try { p = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return cfg; }
  if (!p || typeof p !== 'object') return cfg;
  if (Number.isFinite(Number(p.perDeal))) {
    cfg.perDeal = Math.max(0, Math.min(1e12, Math.floor(Number(p.perDeal))));
  }
  if (p.labels && typeof p.labels === 'object') {
    for (const k of Object.keys(cfg.labels)) {
      const v = p.labels[k];
      if (typeof v === 'string' && v.trim()) cfg.labels[k] = v.trim().slice(0, 40);
    }
  }
  return cfg;
}

function yoz(input) { return oqi(input); }

module.exports = { DEFAULT, standart, oqi, yoz };
