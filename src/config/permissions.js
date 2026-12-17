/**
 * RUXSATLAR KATALOGI
 * ═══════════════════════════════════════════════════════════════
 * Ilgari ruxsat faqat BO'LIM darajasida edi: xodim bo'limni ko'radi yoki
 * ko'rmaydi. Endi har bir bo'lim ichida alohida AMALLAR ham boshqariladi —
 * masalan operator sdelkani ko'rishi va qo'shishi mumkin, lekin o'chira
 * olmaydi; omborni ko'radi, lekin qoldiq qo'sha olmaydi.
 *
 * Ruxsat kaliti: "modul.amal" (masalan "deals.delete", "warehouse.fill").
 *
 * Katalog TARIFga bog'langan: modul shu tarifda yo'q bo'lsa, uning
 * ruxsatlari sozlamalar sahifasida umuman ko'rinmaydi.
 */

const { hasModule } = require('./edition');

/** Har bir modulning boshqariladigan amallari. */
const MODULE_ACTIONS = {
  deals: {
    label: 'Sdelkalar',
    icon: 'fa-handshake',
    actions: [
      { key: 'create',       label: "Sdelka qo'shish" },
      { key: 'edit',         label: 'Sdelkani tahrirlash' },
      { key: 'delete',       label: "Sdelkani o'chirish" },
      { key: 'change_stage', label: 'Bosqichni o\'zgartirish' },
      { key: 'export',       label: 'Excelga chiqarish' },
      // Odatda xodim faqat o'ziniki, biriktirilmagan va o'ziga vazifa
      // berilgan sdelkalarni ko'radi. Bu ruxsat bilan — admin kabi HAMMASINI
      // (masalan kiruvchi qo'ng'iroqlarni qabul qiladigan operator)
      { key: 'view_all',     label: "Barcha xodimlarning sdelkalarini ko'rish" }
    ]
  },
  clients: {
    label: 'Mijozlar',
    icon: 'fa-users',
    actions: [
      { key: 'create', label: "Mijoz qo'shish" },
      { key: 'edit',   label: 'Mijozni tahrirlash' },
      { key: 'delete', label: "Mijozni o'chirish" },
      { key: 'debt',   label: 'Qarzdorlikni o\'zgartirish' }
    ]
  },
  tasks: {
    label: 'Vazifalar',
    icon: 'fa-check-circle',
    actions: [
      { key: 'create', label: "Vazifa qo'shish" },
      { key: 'edit',   label: 'Vazifani tahrirlash' },
      { key: 'delete', label: "Vazifani o'chirish" }
    ]
  },
  warehouse: {
    label: 'Ombor',
    icon: 'fa-warehouse',
    actions: [
      { key: 'fill',     label: "Omborga qoldiq qo'shish" },
      { key: 'transfer', label: "Ombordan omborga ko'chirish" },
      { key: 'edit',     label: 'Qoldiqni tuzatish va hisobdan chiqarish' },
      { key: 'inventory', label: 'Inventarizatsiya (sanoq) o\'tkazish' },
      { key: 'delete',   label: "Mahsulot/rangni o'chirish" },
      { key: 'catalog',  label: 'Mahsulot katalogi va tan narx' }
    ]
  },
  expenses: {
    label: 'Xarajatlar',
    icon: 'fa-receipt',
    actions: [
      { key: 'create', label: "Xarajat qo'shish" },
      { key: 'edit',   label: 'Xarajatni tahrirlash' },
      { key: 'delete', label: "Xarajatni o'chirish" }
    ]
  },
  nasiya: {
    label: 'Nasiya va qarzdorlik',
    icon: 'fa-wallet',
    actions: [
      { key: 'create',  label: "Nasiya qo'shish" },
      { key: 'payment', label: "To'lov qabul qilish" },
      { key: 'edit',    label: 'Nasiya rejasini tahrirlash' },
      { key: 'delete',  label: "Nasiyani o'chirish" }
    ]
  },
  kpi: {
    label: 'Oylik va KPI',
    icon: 'fa-file-invoice-dollar',
    actions: [
      { key: 'edit_salary', label: 'Oylik belgilash' },
      { key: 'fine',        label: 'Jarima qo\'shish/olib tashlash' }
    ]
  },
  telephony: {
    label: 'Telefoniya',
    icon: 'fa-phone-alt',
    actions: [
      { key: 'dial',   label: "Qo'ng'iroq qilish" },
      { key: 'delete', label: "Qo'ng'iroq yozuvini o'chirish" }
    ]
  },
  instagram: {
    label: 'Instagram',
    icon: 'fa-instagram',
    actions: [{ key: 'send', label: 'Xabar yuborish' }]
  },
  telegram: {
    label: 'Telegram',
    icon: 'fa-telegram',
    actions: [{ key: 'send', label: 'Xabar yuborish' }]
  },
  trello: {
    label: 'Trello',
    icon: 'fa-trello',
    actions: [
      { key: 'create', label: "Kartochka qo'shish" },
      { key: 'edit',   label: "Kartochkani ko'chirish/tahrirlash" },
      { key: 'delete', label: "Kartochkani o'chirish" }
    ]
  },
  sms: {
    label: 'SMS rassilka',
    icon: 'fa-sms',
    actions: [
      { key: 'send',     label: 'Mijozga bitta SMS yuborish' },
      { key: 'campaign', label: 'Ommaviy rassilka yaratish va yuborish' }
    ]
  },
  attendance: {
    label: 'Davomat',
    icon: 'fa-user-clock',
    actions: [
      { key: 'view_all', label: "Barcha xodimlar davomatini ko'rish" },
      { key: 'edit',     label: 'Davomatni tuzatish (sababli, ta\'til)' }
    ]
  },
  ai: {
    label: 'Selo AI',
    icon: 'fa-robot',
    actions: [{ key: 'use', label: 'AI dan foydalanish' }]
  },
  extras: {
    label: "Qo'shimcha (shopir, filial)",
    icon: 'fa-folder-plus',
    actions: [
      { key: 'create', label: "Yozuv qo'shish" },
      { key: 'edit',   label: 'Tahrirlash' },
      { key: 'delete', label: "O'chirish" }
    ]
  }
};

/** Operatorga bo'lim sifatida berilishi mumkin bo'lgan modullar. */
const GRANTABLE_SECTIONS = ['expenses', 'warehouse', 'instagram', 'telegram', 'nasiya', 'ai', 'kpi', 'telephony', 'trello', 'extras', 'sms', 'attendance'];

/** Shu TARIFda mavjud modullar bo'yicha katalog. */
function catalog() {
  const out = [];
  for (const [mod, def] of Object.entries(MODULE_ACTIONS)) {
    if (!hasModule(mod)) continue;
    out.push({
      module: mod,
      label: def.label,
      icon: def.icon,
      // Bo'limning o'zi yoqib-o'chirilishi mumkinmi (Sdelkalar/Mijozlar/
      // Vazifalar — CRM yadrosi, ular hamma uchun ochiq qoladi).
      grantableSection: GRANTABLE_SECTIONS.includes(mod),
      actions: def.actions.map(a => ({ key: mod + '.' + a.key, label: a.label }))
    });
  }
  return out;
}

/** Shu tarifda haqiqiy mavjud bo'lgan barcha amal kalitlari. */
function allActionKeys() {
  return catalog().flatMap(m => m.actions.map(a => a.key));
}

/** Shu tarifda berilishi mumkin bo'lgan bo'limlar. */
function grantableSections() {
  return GRANTABLE_SECTIONS.filter(hasModule);
}

/**
 * Ruxsati hali BIR MARTA HAM saqlanmagan operatorning standart amallari.
 * Ilgari bunday operator (masalan, yangi qo'shilgan) hech narsa qila olmasdi —
 * lid qo'shish, bosqich o'zgartirish, vazifa ham 403 edi; rahbar Ruxsatlar
 * sahifasini to'ldirmaguncha xodim ishlay olmasdi. Endi kundalik savdo ishi
 * ochiq; o'chirish, eksport, barcha sdelkalar va moliya — faqat rahbar berganda.
 * Rahbar ruxsatni bir marta saqlasa — aynan o'sha amal qiladi (bu ro'yxat emas).
 */
const OPERATOR_DEFAULT_ACTIONS = Object.freeze([
  'deals.create', 'deals.edit', 'deals.change_stage',
  'clients.create', 'clients.edit',
  'tasks.create', 'tasks.edit'
]);

module.exports = { MODULE_ACTIONS, catalog, allActionKeys, grantableSections, GRANTABLE_SECTIONS, OPERATOR_DEFAULT_ACTIONS };
