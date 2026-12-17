/**
 * Loglarga shaxsiy ma'lumot (telefon, ism, xabar matni, lead to'liq
 * tanasi) yozilmasligi uchun yordamchilar. Railway/hosting loglari
 * uchinchi tomonda saqlanadi va odatda uzoq turadi.
 *
 * Integratsiyani sozlashda xom payload kerak bo'lsa, vaqtincha:
 *   LOG_RAW_PAYLOADS=true   (production'da ishlamaydi)
 */
const RAW_ALLOWED = () => process.env.LOG_RAW_PAYLOADS === 'true' && process.env.NODE_ENV !== 'production';

function maskPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (!d) return '—';
  return d.length <= 4 ? '***' : '***' + d.slice(-4);
}

function maskName(n) {
  const s = String(n || '').trim();
  return s ? s[0] + '***' : '—';
}

/** Xom payload: faqat ruxsat bo'lsa to'liq, aks holda kalitlar ro'yxati. */
function rawPayload(obj) {
  if (RAW_ALLOWED()) return JSON.stringify(obj).slice(0, 4000);
  if (!obj || typeof obj !== 'object') return typeof obj;
  return `{keys: ${Object.keys(obj).slice(0, 30).join(', ')}}`;
}

module.exports = { maskPhone, maskName, rawPayload };
