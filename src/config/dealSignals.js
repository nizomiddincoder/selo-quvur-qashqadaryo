// ═══════════════════════════════════════════════════════════════════
//  LID SIGNALLARI — SOZLAMA (har korxona o'zi moslaydi)
//
//  timer.greenMin — shu daqiqagacha javobsiz lid YASHIL (yangi, vaqt bor);
//  timer.redMin   — shu daqiqadan oshsa QIZIL va pulsatsiya (kechikdi);
//                   oraliq — SARIQ.
//  noAnswer.limit — "Ko'tarmadi" ketma-ket shuncha bo'lsa operator va
//                   rahbarga bildirishnoma, kartochkada "Otkazga o'tkazish"
//                   taklifi (avtomatik otkaz QILINMAYDI — qarorni xodim qiladi).
//
//  Bazadagi JSON ishonchsiz: buzilgan/chegaradan tashqari qiymat standartga
//  qaytadi, hech qachon yiqilmaydi (kpiConfig.js bilan bir xil uslub).
// ═══════════════════════════════════════════════════════════════════

const DEFAULT = Object.freeze({
  timer: Object.freeze({ greenMin: 10, redMin: 30 }),
  noAnswer: Object.freeze({ limit: 3 })
});

const clampInt = (v, min, max) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null;
};

function standart() {
  return { timer: { ...DEFAULT.timer }, noAnswer: { ...DEFAULT.noAnswer } };
}

function oqi(raw) {
  const cfg = standart();
  if (!raw) return cfg;
  let p;
  try { p = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return cfg; }
  if (!p || typeof p !== 'object') return cfg;
  const t = p.timer || {};
  const g = clampInt(t.greenMin, 1, 10080);
  const r = clampInt(t.redMin, 1, 10080);
  if (g !== null) cfg.timer.greenMin = g;
  if (r !== null) cfg.timer.redMin = r;
  // Qizil chegara yashildan katta bo'lishi shart — aks holda sariq oraliq yo'qoladi
  if (cfg.timer.redMin <= cfg.timer.greenMin) cfg.timer.redMin = cfg.timer.greenMin + 1;
  const l = clampInt(p.noAnswer && p.noAnswer.limit, 1, 50);
  if (l !== null) cfg.noAnswer.limit = l;
  return cfg;
}

/** Saqlashdan oldin: noto'g'ri qiymat — xato (sozlama sahifasi tushunarli xabar ko'rsatadi). */
// Qat'iy: chegaradan tashqari qiymat jimgina "to'g'rilanmaydi", rad etiladi
const strictInt = (v, min, max) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

function tekshir(input) {
  const src = input && typeof input === 'object' ? input : {};
  const t = src.timer || {};
  const g = strictInt(t.greenMin, 1, 10080);
  const r = strictInt(t.redMin, 1, 10080);
  const l = strictInt(src.noAnswer && src.noAnswer.limit, 1, 50);
  if (g === null || r === null) return { error: "Taymer chegaralarini daqiqada kiriting" };
  if (r <= g) return { error: "Qizil chegara yashil chegaradan katta bo'lishi kerak" };
  if (l === null) return { error: "Ko'tarmadi limiti 1 dan 50 gacha bo'lishi kerak" };
  return { config: { timer: { greenMin: g, redMin: r }, noAnswer: { limit: l } } };
}

module.exports = { DEFAULT, standart, oqi, tekshir };
