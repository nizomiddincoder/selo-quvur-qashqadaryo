// ═══════════════════════════════════════════════════════════════════
//  BOSQICH TURLARI (kind) — nomdan MUSTAQIL ma'no
//
//  MUAMMO: butun tizim bosqichning MA'NOSINI uning NOMIDAN topardi:
//    stage.name.toLowerCase().includes('nasiya')
//  Natijada mijoz bosqichni "Bo'lib to'lash" deb qayta nomlasa,
//  uning nasiyalari Nasiya bo'limidan ham, Tahlildan ham yo'qolardi —
//  qarzdorlik 0 bo'lib, kassa yo'q pulni ko'rsatib turardi.
//
//  YECHIM: har bir bosqichda "kind" ustuni bor. Nom — faqat ko'rinish
//  uchun, ma'noni esa kind belgilaydi. Mijoz bosqichni xohlagancha
//  nomlaydi, bog'lanish buzilmaydi.
//
//  kind = null bo'lgan bosqich — mijoz o'zi qo'shgan oddiy bosqich.
// ═══════════════════════════════════════════════════════════════════

const KINDS = {
  new:         { label: 'Yangi',        izoh: 'Yangi kelgan lead' },
  negotiation: { label: 'Peregavor',    izoh: 'Muzokara olib borilmoqda' },
  no_answer:   { label: "Ko'tarmadi",   izoh: "Mijoz telefonni ko'tarmadi" },
  callback:    { label: 'Qayta aloqa',  izoh: 'Keyinroq qayta bog\'lanish kerak' },
  won:         { label: '100% Zakaz',   izoh: 'Sotuv yakunlandi — pul to\'liq olindi' },
  lost:        { label: 'Otkaz',        izoh: 'Mijoz rad etdi' },
  nasiya:      { label: 'Nasiya',       izoh: 'Bo\'lib to\'lash — Nasiya bo\'limi bilan bog\'lanadi' },
  debtor:      { label: 'Qarzdor',      izoh: 'Qarzi bor — Qarzdorlik bo\'limi bilan bog\'lanadi' }
};

// Yangi korxona uchun standart 8 ta bosqich.
//
// Nasiya va Qarzdor — sotuv YAKUNLANGAN, lekin pulning bir qismi hali
// olinmagan holatlar. Shuning uchun isWon = true (zakaz hisoblanadi),
// to'lanmagan qoldiq esa qarzdorlikka tushadi va kassadan chiqariladi.
//
// TARIF QOIDASI: modul yo'q bo'lsa, o'sha modulga oid bosqich ham
// yaratilmaydi. Basic'da "nasiya" moduli yo'q — demak "Nasiya" va
// "Qarzdor" bosqichlari umuman chiqmaydi (mijoz sotib olmagan
// funksiyaning izi ham qolmasin).
const BARCHA_DEFAULT_STAGES = [
  { kind: 'new',         name: 'Yangi',       color: '#3B82F6', order: 1, statusType: 'new',         isWon: false, isLost: false, isDefault: true },
  { kind: 'negotiation', name: 'Peregavor',   color: '#F59E0B', order: 2, statusType: 'in_progress', isWon: false, isLost: false, isDefault: false },
  { kind: 'no_answer',   name: "Ko'tarmadi",  color: '#EF4444', order: 3, statusType: 'in_progress', isWon: false, isLost: false, isDefault: false },
  { kind: 'callback',    name: 'Qayta aloqa', color: '#F97316', order: 4, statusType: 'in_progress', isWon: false, isLost: false, isDefault: false },
  { kind: 'won',         name: '100% Zakaz',  color: '#10B981', order: 5, statusType: 'won',         isWon: true,  isLost: false, isDefault: false },
  { kind: 'lost',        name: 'Otkaz',       color: '#DC2626', order: 6, statusType: 'lost',        isWon: false, isLost: true,  isDefault: false },
  { kind: 'nasiya',      name: 'Nasiya',      color: '#8B5CF6', order: 7, statusType: 'won',         isWon: true,  isLost: false, isDefault: false },
  { kind: 'debtor',      name: 'Qarzdor',     color: '#0EA5E9', order: 8, statusType: 'won',         isWon: true,  isLost: false, isDefault: false }
];

// Bu build'da tarif cheklovi bormi? (demo'da edition.js yo'q)
let edition;
try { edition = require('./edition'); } catch (e) { edition = { hasModule: () => true }; }

// Har bir bosqich qaysi modulga bog'liq. Ro'yxatda bo'lmagani —
// hamma tarifda bor.
const KIND_MODULI = { nasiya: 'nasiya', debtor: 'nasiya' };

// Berilgan tarif (plan satri / tenant obyekti; bo'sh bo'lsa joriy so'rov
// tenanti yoki build tarifi) uchun standart bosqichlar. Tarif endi tenant
// darajasida, shuning uchun ro'yxat modul yuklanganda emas, chaqirilganda
// hisoblanadi.
function defaultStagesFor(ctx) {
  return BARCHA_DEFAULT_STAGES
    .filter(st => { const m = KIND_MODULI[st.kind]; return !m || edition.hasModule(m, ctx); })
    .map((st, i) => ({ ...st, order: i + 1 }));   // tartib uzluksiz qolsin
}

// Eski (kind ustuni to'ldirilmagan) bosqichlar uchun — nomiga qarab
// taxmin qilamiz. Bu FAQAT bir marta, ustunni to'ldirish uchun
// ishlatiladi; kundalik mantiq hech qachon nomga qaramaydi.
function nomdanTaxmin(name) {
  const n = String(name || '').toLowerCase();
  if (/nasiya|muddatli|bo'?lib to'?lash|bolib tolash|kredit|rassrochka/.test(n)) return 'nasiya';
  if (/qarzdor|qarz/.test(n)) return 'debtor';
  if (/otkaz|o'?tkaz|rad|yo'?qot|yoqot|lost|bekor/.test(n)) return 'lost';
  if (/100%|zakaz|yutil|sotil|won/.test(n)) return 'won';
  if (/qayta aloqa|qayta|callback/.test(n)) return 'callback';
  if (/ko'?tarmadi|kotarmadi|javob bermadi|no.?answer/.test(n)) return 'no_answer';
  if (/peregavor|muzokara|taklif|negotiat/.test(n)) return 'negotiation';
  if (/yangi|new|lead/.test(n)) return 'new';
  return null;
}

// Bosqichning ma'nosi. kind bor bo'lsa — o'sha, aks holda nomdan
// taxmin (eski bazalar uchun orqaga moslik).
function kindOf(stage) {
  if (!stage) return null;
  if (stage.kind) return stage.kind;
  return nomdanTaxmin(stage.name);
}

const isNasiya = (stage) => kindOf(stage) === 'nasiya';
const isDebtor = (stage) => kindOf(stage) === 'debtor';
// "Qoldiq qarzi bo'lishi mumkin" — nasiya ham, qarzdor ham.
const qarzliMi = (stage) => { const k = kindOf(stage); return k === 'nasiya' || k === 'debtor'; };

// Foydalanuvchi kiritgan kind haqiqiymi? (API'ga ishonch yo'q)
function togriKind(k) {
  return (k && Object.prototype.hasOwnProperty.call(KINDS, k)) ? k : null;
}

module.exports = { KINDS, BARCHA_DEFAULT_STAGES, defaultStagesFor, nomdanTaxmin, kindOf, isNasiya, isDebtor, qarzliMi, togriKind,
  // Orqaga moslik: DEFAULT_STAGES — joriy so'rov tenanti (yoki build tarifi) uchun
  get DEFAULT_STAGES() { return defaultStagesFor(); } };
