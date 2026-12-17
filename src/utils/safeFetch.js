/**
 * SSRF'ga chidamli tashqi URL yuklovchi.
 *
 * Tashqi manbadan kelgan URL'ni (webhook'dagi qo'ng'iroq yozuvi va h.k.)
 * server o'zi yuklasa, tajovuzkor ichki manzillarni ko'rsatib qo'yishi
 * mumkin: bulut metadata (169.254.169.254), localhost:5432, Railway ichki
 * tarmog'i (*.railway.internal) va hokazo. Bu modul:
 *   • faqat http/https;
 *   • IP manzilni ULANISH PAYTIDA tekshiradi (DNS'dan keyin, `lookup`
 *     orqali) — DNS rebinding bilan ham aylanib o'tib bo'lmaydi;
 *   • yo'naltirishlarni (redirect) qo'lda, har birini qayta tekshirib,
 *     ko'pi bilan 3 marta kuzatadi;
 *   • javob hajmini oqim davomida cheklaydi va vaqt chegarasi qo'yadi.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||   // CGNAT
      (a === 169 && b === 254) ||              // link-local / metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224;                                // multicast / reserved
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') ||
      v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
  }
  return true;
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options.family || 4 }];
    const bad = list.find(a => isPrivateIp(a.address));
    if (bad || !list.length) {
      return callback(Object.assign(new Error(`SSRF himoyasi: ichki manzil rad etildi (${hostname})`), { code: 'ESSRF' }));
    }
    if (options && options.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

/**
 * @returns {Promise<{status:number, headers:object, body:Buffer}>}
 */
function safeFetch(rawUrl, { maxBytes = 20 * 1024 * 1024, timeoutMs = 20000, maxRedirects = 3, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch (_) { return reject(new Error('URL noto\'g\'ri')); }
    if (!['http:', 'https:'].includes(url.protocol)) return reject(new Error('Faqat http/https ruxsat etiladi'));
    if (url.username || url.password) return reject(new Error('URL ichida login/parol ruxsat etilmaydi'));
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivateIp(url.hostname.replace(/^\[|\]$/g, ''))) {
      return reject(Object.assign(new Error('SSRF himoyasi: ichki manzil rad etildi'), { code: 'ESSRF' }));
    }

    const lib = url.protocol === 'https:' ? https : http;
    // Umumiy muddat (deadline) — `timeout` faqat ULANISH bo'shligini kuzatadi:
    // sekin tomchilab beruvchi server so'rovni cheksiz ushlab turardi.
    let deadline = null;
    const req = lib.get(url, { lookup: guardedLookup, headers, timeout: timeoutMs }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        clearTimeout(deadline);
        if (maxRedirects <= 0) return reject(new Error('Juda ko\'p yo\'naltirish'));
        const nextUrl = new URL(res.headers.location, url);
        // Boshqa hostga yo'naltirilsa Authorization/Cookie sarlavhalari uzatilmaydi
        const nextHeaders = nextUrl.host === url.host ? headers
          : Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(authorization|cookie|x-api-key)$/i.test(k)));
        return resolve(safeFetch(nextUrl.toString(), { maxBytes, timeoutMs, maxRedirects: maxRedirects - 1, headers: nextHeaders }));
      }
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > maxBytes) { res.destroy(); return reject(new Error('Fayl hajmi chegaradan katta')); }
      const chunks = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { res.destroy(); reject(new Error('Fayl hajmi chegaradan katta')); return; }
        chunks.push(c);
      });
      res.on('end', () => { clearTimeout(deadline); resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); });
      res.on('error', reject);
    });
    deadline = setTimeout(() => { req.destroy(new Error('Vaqt tugadi (umumiy muddat)')); }, timeoutMs * 2);
    req.on('timeout', () => { req.destroy(new Error('Vaqt tugadi')); });
    req.on('error', (e) => { clearTimeout(deadline); reject(e); });
  });
}

module.exports = { safeFetch, isPrivateIp };
