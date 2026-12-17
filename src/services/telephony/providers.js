/**
 * IP-TELEFONIYA PROVAYDERLARI REYESTRI
 * ═══════════════════════════════════════════════════════════════
 * O'zbekistonda kompaniyalar eng ko'p ishlatadigan ATS/SIP xizmatlari.
 * Har bir provayder uchun: qaysi maydonlar kerakligi, ularni qayerdan
 * olish va webhook manzili qanday sozlanishi.
 *
 * Nega reyestr kerak: ilgari provayder faqat TELEPHONY_PROVIDER env
 * o'zgaruvchisidan olinardi — ya'ni butun server uchun BITTA provayder,
 * va uni ulash uchun serverni qayta ishga tushirish kerak edi. Mijoz
 * o'zining ATS'ini interfeys orqali ulay olmasdi. Endi sozlama har bir
 * korxona uchun alohida (CompanySettings) va Integratsiyalar sahifasidan
 * kiritiladi.
 */

const PROVAYDERLAR = [
  {
    key: 'onlinepbx',
    nom: 'OnlinePBX',
    izoh: "O'zbekiston va MDHda eng ko'p ishlatiladigan bulutli ATS",
    icon: 'fa-cloud',
    rang: '#0EA5E9',
    // Qaysi maydonlar to'ldirilishi kerak
    maydonlar: [
      { key: 'telephonyDomain', label: 'Domen', placeholder: 'kompaniya.onpbx.ru', majburiy: true,
        yordam: 'OnlinePBX kabinetidagi domeningiz (masalan kompaniya.onpbx.ru)' },
      { key: 'telephonyApiKey', label: 'API kalit (key_id)', placeholder: 'xxxxxxxx', majburiy: true, sir: true,
        yordam: 'Sozlamalar → API → kalit yaratish' },
      { key: 'telephonyApiSecret', label: 'API maxfiy kalit (key)', placeholder: '••••••••', majburiy: true, sir: true },
      { key: 'telephonyExtension', label: 'Ichki raqam', placeholder: '101', majburiy: false,
        yordam: 'Operatorning ichki raqami — qo\'ng\'iroq shundan boshlanadi' }
    ],
    webhookYordam: 'OnlinePBX kabinetida: Sozlamalar → Webhook (Callback URL) → quyidagi manzilni qo\'ying'
  },
  {
    key: 'sipuni',
    nom: 'Sipuni',
    izoh: 'Bulutli ATS va qo\'ng\'iroqlar statistikasi',
    icon: 'fa-phone-volume',
    rang: '#22C55E',
    maydonlar: [
      { key: 'telephonyDomain', label: 'Foydalanuvchi ID', placeholder: '123456', majburiy: true,
        yordam: 'Sipuni kabinetidagi user ID' },
      { key: 'telephonyApiKey', label: 'Maxfiy kalit', placeholder: '••••••••', majburiy: true, sir: true,
        yordam: 'Sozlamalar → Integratsiyalar → Maxfiy kalit' },
      { key: 'telephonyExtension', label: 'Ichki raqam', placeholder: '101', majburiy: true }
    ],
    webhookYordam: 'Sipuni: Sozlamalar → Integratsiyalar → CRM webhook manzili'
  },
  {
    key: 'zadarma',
    nom: 'Zadarma',
    izoh: 'Arzon SIP raqamlar va bulutli ATS',
    icon: 'fa-headset',
    rang: '#F59E0B',
    maydonlar: [
      { key: 'telephonyApiKey', label: 'API kalit', placeholder: 'xxxxxxxx', majburiy: true, sir: true },
      { key: 'telephonyApiSecret', label: 'API maxfiy kalit', placeholder: '••••••••', majburiy: true, sir: true,
        yordam: 'Zadarma kabineti → Sozlamalar → API' },
      { key: 'telephonyExtension', label: 'Ichki raqam (SIP)', placeholder: '100', majburiy: true }
    ],
    webhookYordam: 'Zadarma: Sozlamalar → Integratsiyalar va API → Bildirishnomalar URL'
  },
  {
    key: 'mango',
    nom: 'Mango Office',
    izoh: 'Virtual ATS va qo\'ng\'iroqlar tahlili',
    icon: 'fa-mobile-screen',
    rang: '#EF4444',
    maydonlar: [
      { key: 'telephonyApiKey', label: 'API kalit', placeholder: 'xxxxxxxx', majburiy: true, sir: true },
      { key: 'telephonyApiSecret', label: 'Maxfiy kalit', placeholder: '••••••••', majburiy: true, sir: true },
      { key: 'telephonyExtension', label: 'Ichki raqam', placeholder: '101', majburiy: true }
    ],
    webhookYordam: 'Mango Office: Sozlamalar → API → Voqealar uchun URL'
  },
  {
    key: 'asterisk',
    nom: 'Asterisk / FreePBX',
    izoh: "O'z serveringizdagi ATS (SIP trunk: Uzbektelecom, Beeline va h.k.)",
    icon: 'fa-server',
    rang: '#8B5CF6',
    maydonlar: [
      { key: 'telephonyDomain', label: 'ATS manzili', placeholder: 'https://pbx.kompaniya.uz', majburiy: true,
        yordam: 'Asterisk ARI yoki AMI HTTP interfeysi manzili' },
      { key: 'telephonyApiKey', label: 'Foydalanuvchi', placeholder: 'selocrm', majburiy: true },
      { key: 'telephonyApiSecret', label: 'Parol', placeholder: '••••••••', majburiy: true, sir: true },
      { key: 'telephonyExtension', label: 'Ichki raqam', placeholder: '101', majburiy: true }
    ],
    webhookYordam: "Asterisk dialplan'ida qo'ng'iroq tugagach shu manzilga POST yuboring (curl yoki AGI)"
  },
  {
    key: 'generic',
    nom: 'Boshqa ATS (universal)',
    izoh: "Ro'yxatda yo'q provayder — webhook orqali ulanadi",
    icon: 'fa-plug',
    rang: '#64748B',
    maydonlar: [
      { key: 'telephonyCallUrl', label: "Qo'ng'iroq qilish URL (ixtiyoriy)", placeholder: 'https://ats.uz/call?to={raqam}&from={ichki}', majburiy: false,
        yordam: "{raqam} va {ichki} o'rniga haqiqiy qiymatlar qo'yiladi" },
      { key: 'telephonyExtension', label: 'Ichki raqam', placeholder: '101', majburiy: false }
    ],
    webhookYordam: "ATS'ingiz qo'ng'iroq tugagach shu manzilga JSON POST yuborsin"
  }
];

const XARITA = Object.fromEntries(PROVAYDERLAR.map(p => [p.key, p]));

/** Provayder ma'lumoti (topilmasa — universal). */
function provayder(key) {
  return XARITA[String(key || '').toLowerCase()] || XARITA.generic;
}

/**
 * Sozlama to'liq to'ldirilganmi?
 * @returns {{toliq: boolean, yetishmayotgan: string[]}}
 */
function tekshir(key, sozlama) {
  const p = provayder(key);
  const yetishmayotgan = p.maydonlar
    .filter(m => m.majburiy && !String((sozlama || {})[m.key] || '').trim())
    .map(m => m.label);
  return { toliq: yetishmayotgan.length === 0, yetishmayotgan };
}

/** Interfeys uchun — sirlar chiqarilmaydi, faqat to'ldirilgani belgilanadi. */
function royxat() {
  return PROVAYDERLAR.map(p => ({
    key: p.key, nom: p.nom, izoh: p.izoh, icon: p.icon, rang: p.rang,
    maydonlar: p.maydonlar, webhookYordam: p.webhookYordam
  }));
}

module.exports = { PROVAYDERLAR, provayder, tekshir, royxat };
