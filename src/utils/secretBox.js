/**
 * Bazadagi maxfiy maydonlarni shifrlash — AES-256-GCM.
 *
 * Telegram MTProto sessiya satri = akkauntning TO'LIQ kaliti: kim uni
 * qo'lga kiritsa, parol va SMS kodsiz o'sha Telegram profilga kiradi
 * (yozishmalar, guruhlar, kontaktlar). Shuning uchun u bazada ochiq
 * turmasligi kerak — baza zaxirasi yoki SQL-dump sizib chiqsa ham.
 *
 * Kalit: DATA_ENCRYPTION_KEY (tavsiya etiladi, kamida 32 belgi), u bo'lmasa
 * SESSION_SECRET (production'da doim majburiy). Kalit almashtirilsa eski
 * shifrlangan qiymatlar ochilmaydi — open() null qaytaradi va foydalanuvchi
 * Telegramni qayta ulaydi (xavfsiz tomonga yiqiladi).
 *
 * Formatlar:
 *   "enc:v2:" + base64(iv(12) | tag(16) | shifr) — kontekst (AAD) bilan.
 *       Kontekst (masalan "telegram:session:tenant:7") shifrga bog'lanadi:
 *       qiymat boshqa kompaniya qatoriga yoki boshqa maydonga ko'chirilsa
 *       autentifikatsiya tegi mos kelmaydi va open() null qaytaradi.
 *   "enc:v1:" — kontekstsiz eski shifr; o'qiladi, keyingi saqlashda v2'ga.
 *   prefiks yo'q — eski ochiq yozuv; o'zgarishsiz qaytariladi.
 * IV har safar tasodifiy (12 bayt) — bir xil matn ikki xil shifr beradi.
 */
const crypto = require('crypto');

const PREFIX_V1 = 'enc:v1:';
const PREFIX_V2 = 'enc:v2:';
let cachedKey = null;
let cachedFrom = null;

function getKey() {
  const secret = process.env.DATA_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('DATA_ENCRYPTION_KEY yoki SESSION_SECRET sozlanmagan');
    }
    // Faqat lokal dev: kalitsiz ham ishlasin (production'da yuqorida to'xtaydi)
    return crypto.createHash('sha256').update('selo-dev-only-secretbox').digest();
  }
  if (cachedFrom !== secret) {
    cachedKey = crypto.scryptSync(secret, 'selo-secretbox-v1', 32);
    cachedFrom = secret;
  }
  return cachedKey;
}

/**
 * Qiymat shifrlanganmi? `context` berilsa — aynan joriy formatda (v2)
 * shifrlanganmi (v1/ochiq yozuvni v2'ga o'tkazish kerakligini bilish uchun).
 */
function isSealed(value, context) {
  if (typeof value !== 'string') return false;
  if (context !== undefined) return value.startsWith(PREFIX_V2);
  return value.startsWith(PREFIX_V2) || value.startsWith(PREFIX_V1);
}

/** Shifrlaydi. `context` berilsa (tavsiya) — v2, kontekstga bog'langan. */
function seal(plain, context) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv, { authTagLength: 16 });
  if (context !== undefined) cipher.setAAD(Buffer.from(String(context), 'utf8'));
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const prefix = context !== undefined ? PREFIX_V2 : PREFIX_V1;
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

/**
 * Shifrni ochadi. Kalit yoki kontekst mos kelmasa, ma'lumot buzilgan
 * bo'lsa — null (xavfsiz tomonga yiqiladi: foydalanuvchi qayta ulaydi).
 */
function open(value, context) {
  if (value === null || value === undefined || value === '') return null;
  const v2 = value.startsWith(PREFIX_V2);
  if (!v2 && !value.startsWith(PREFIX_V1)) return String(value); // eski ochiq yozuv
  // v2 qiymat faqat o'z konteksti bilan ochiladi
  if (v2 && context === undefined) return null;
  try {
    const buf = Buffer.from(value.slice(PREFIX_V1.length), 'base64');
    if (buf.length < 29) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), buf.subarray(0, 12), { authTagLength: 16 });
    if (v2) decipher.setAAD(Buffer.from(String(context), 'utf8'));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  } catch (_) {
    return null;
  }
}

module.exports = { seal, open, isSealed };
