/**
 * Zaxira fayllarini shifrlash — AES-256-GCM (autentifikatsiyalangan).
 *
 * Zaxirada mijozlar (ism, telefon, qarz), sdelkalar va xodimlar bor —
 * diskda yoki nusxa ko'chirilganda ochiq turmasligi kerak.
 *
 * Kalit: BACKUP_ENCRYPTION_KEY (kamida 32 belgi; scrypt orqali 256-bit
 * kalitga aylantiriladi, har fayl uchun alohida tuz). Kalitni yo'qotish =
 * zaxirani yo'qotish: uni parol menejerida alohida saqlang.
 *
 * Fayl formati: "SELOENC1" | salt(16) | iv(12) | tag(16) | shifrlangan matn
 */
const crypto = require('crypto');

const MAGIC = Buffer.from('SELOENC1');

function getKeyMaterial() {
  const k = process.env.BACKUP_ENCRYPTION_KEY;
  return (k && k.length >= 32) ? k : null;
}

function encryptBuffer(plain) {
  const secret = getKeyMaterial();
  if (!secret) throw new Error('BACKUP_ENCRYPTION_KEY sozlanmagan (kamida 32 belgi)');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(secret, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), enc]);
}

function isEncrypted(buf) {
  return Buffer.isBuffer(buf) && buf.length > 52 && buf.subarray(0, 8).equals(MAGIC);
}

function decryptBuffer(buf) {
  if (!isEncrypted(buf)) throw new Error('Fayl shifrlangan zaxira formatida emas');
  const secret = getKeyMaterial();
  if (!secret) throw new Error('BACKUP_ENCRYPTION_KEY sozlanmagan');
  const salt = buf.subarray(8, 24), iv = buf.subarray(24, 36), tag = buf.subarray(36, 52);
  const key = crypto.scryptSync(secret, salt, 32);
  // authTagLength aniq: qisqartirilgan teg bilan soxtalashtirib bo'lmasin
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(52)), decipher.final()]);
}

module.exports = { encryptBuffer, decryptBuffer, isEncrypted, hasBackupKey: () => !!getKeyMaterial() };
