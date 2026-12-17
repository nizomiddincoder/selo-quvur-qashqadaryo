// ═══════════════════════════════════════════════════════════════════
//  DOIMIY SAQLASH JOYI
//
//  Railway kabi platformalarda konteyner diski VAQTINCHALIK — har safar
//  qayta deploy qilinganda butunlay tozalanadi. Mijoz yuborgan rasm/
//  hujjat, vazifaga biriktirilgan fayl va zaxira nusxalar shu sababli
//  har deploy'da yo'qolib ketardi (mijoz buni sezmaydi, fayl ochilmay
//  qoladi yoki zaxira "bor" deb o'ylab, aslida topilmaydi).
//
//  YECHIM: production'da Railway'ga bitta persistent Volume ulanadi va
//  PERSISTENT_DATA_DIR muhit o'zgaruvchisi shu volume yo'liga (masalan
//  "/data") ko'rsatiladi. Railway'da bitta xizmatga faqat bitta volume
//  ulash mumkin bo'lgani uchun uploads va backups ikkalasi ham shu bitta
//  papka ostida (alohida quyi-papkalarda) turadi.
//
//  Muhit o'zgaruvchisi sozlanmagan bo'lsa (lokal dev), eski yo'llar
//  ishlatiladi — kod bu holatda ham to'liq ishlayveradi, faqat vaqtincha
//  bo'lib qoladi (lokal ishlashda bu muammo emas).
// ═══════════════════════════════════════════════════════════════════
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const DATA_DIR = process.env.PERSISTENT_DATA_DIR ? path.resolve(process.env.PERSISTENT_DATA_DIR) : null;

const UPLOADS_DIR = DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(ROOT, 'public/uploads');
const BACKUPS_DIR = DATA_DIR ? path.join(DATA_DIR, 'backups') : path.join(ROOT, 'backups');

module.exports = { UPLOADS_DIR, BACKUPS_DIR, PERSISTENT_MODE: !!DATA_DIR };
