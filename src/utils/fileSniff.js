/**
 * Yuklangan fayl mazmuni kengaytmasiga mosligini tekshirish (magic bytes).
 *
 * Kengaytmalar ro'yxati (allowlist) yetarli emas: "rasm.jpg" nomi bilan
 * ichida HTML/skript bo'lgan fayl yuklash mumkin edi. Bu yerda faylning
 * birinchi baytlari e'lon qilingan turga mos kelishi talab qilinadi.
 */
const SIGNATURES = {
  '.jpg':  [[0xFF, 0xD8, 0xFF]],
  '.jpeg': [[0xFF, 0xD8, 0xFF]],
  '.png':  [[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]],
  '.gif':  [[0x47, 0x49, 0x46, 0x38]],
  '.pdf':  [[0x25, 0x50, 0x44, 0x46]],
  '.ogg':  [[0x4F, 0x67, 0x67, 0x53]],
  '.zip':  [[0x50, 0x4B, 0x03, 0x04], [0x50, 0x4B, 0x05, 0x06]],
  '.docx': [[0x50, 0x4B, 0x03, 0x04]],
  '.xlsx': [[0x50, 0x4B, 0x03, 0x04]],
  '.pptx': [[0x50, 0x4B, 0x03, 0x04]],
  '.doc':  [[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]],
  '.xls':  [[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]],
  '.ppt':  [[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]],
  '.rar':  [[0x52, 0x61, 0x72, 0x21, 0x1A, 0x07]]
};

function startsWith(buf, sig, offset = 0) {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (buf[offset + i] !== sig[i]) return false;
  return true;
}

function matchesExtension(buf, ext) {
  if (!Buffer.isBuffer(buf) || !buf.length) return false;
  ext = String(ext || '').toLowerCase();
  if (SIGNATURES[ext]) return SIGNATURES[ext].some(sig => startsWith(buf, sig));
  if (ext === '.webp') return startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && buf.slice(8, 12).toString('latin1') === 'WEBP';
  if (ext === '.mp4') return buf.slice(4, 8).toString('latin1') === 'ftyp';
  if (ext === '.mp3') return startsWith(buf, [0x49, 0x44, 0x33]) || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0);
  if (ext === '.txt' || ext === '.csv') {
    // Matn: boshida NUL bayt yo'q va HTML/skript teglari bilan boshlanmaydi
    const head = buf.slice(0, 4096);
    if (head.includes(0x00)) return false;
    return !/^\s*<(?:!doctype|html|script|svg|\?xml)/i.test(head.toString('utf8'));
  }
  return false;
}

module.exports = { matchesExtension };
