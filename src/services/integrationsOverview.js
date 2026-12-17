/**
 * INTEGRATSIYALAR UMUMIY KO'RINISHI (Sozlamalar → Integratsiyalar)
 * ═══════════════════════════════════════════════════════════════
 * Har bir integratsiya bo'yicha bitta qator: ulanganmi, sog'lommi, qisqa
 * izoh. Tarifda yo'q integratsiya ro'yxatga kirmaydi (edition.hasIntegration).
 *
 * Bu yerda HECH QANDAY sir (kalit, token, parol) qaytarilmaydi — faqat
 * "bor/yo'q" va xavfsiz izoh (masalan, Moizvonki subdomeni).
 *
 * Batafsil sozlash formalari /integrations sahifasida qoladi; har bir
 * qatorda o'sha sahifadagi kartochkaga havola bor (anchor).
 */
const prisma = require('../config/database');
const edition = require('../config/edition');

// plan — edition.EDITION_INTEGRATIONS dagi nom; cat — filtr guruhi
const CATALOG = [
  { key: 'instagram', plan: 'instagram', cat: 'chat', name: 'Instagram Direct', icon: 'fab fa-instagram', color: '#E1306C', desc: "Direct xabarlari CRM'ga tushadi, javob shu yerdan yoziladi" },
  { key: 'telegramAccount', plan: 'telegram', cat: 'chat', name: 'Telegram akkaunt', icon: 'fab fa-telegram-plane', color: '#229ED9', desc: "Shaxsiy profil yozishmalari mijoz kartasida" },
  { key: 'telegramBot', plan: 'telegram', cat: 'chat', name: 'Telegram bot', icon: 'fas fa-robot', color: '#229ED9', desc: 'Bot orqali kelgan murojaatlar lead bo\'ladi' },
  { key: 'wazzup', plan: 'wazzup', cat: 'chat', name: 'Wazzup24', icon: 'fas fa-comments', color: '#16A34A', desc: 'Instagram va Telegram bitta agregator orqali' },
  { key: 'umnico', plan: 'umnico', cat: 'chat', name: 'Umnico', icon: 'fas fa-comment-dots', color: '#0EA5E9', desc: "Wazzup24'ga muqobil xabar agregatori" },
  { key: 'moizvonki', plan: 'telephony', cat: 'phone', name: 'Moizvonki', icon: 'fas fa-mobile-alt', color: '#F59E0B', desc: "Android qo'ng'iroqlari yozuvi bilan CRM'ga" },
  { key: 'sip', plan: 'telephony', cat: 'phone', name: 'IP-telefoniya (SIP / ATS)', icon: 'fas fa-phone-volume', color: '#10B981', desc: 'OnlinePBX, Sipuni, Zadarma, Mango, Asterisk' },
  { key: 'yuboraman', plan: 'yuboraman', cat: 'leads', name: 'Yuboraman.uz', icon: 'fas fa-paper-plane', color: '#6366F1', desc: 'Reklama formalaridan leadlar avtomatik' },
  { key: 'website', plan: 'website', cat: 'leads', name: 'Sayt formasi', icon: 'fas fa-globe', color: '#3B82F6', desc: "Saytdagi ariza formasi to'g'ridan-to'g'ri lead" },
  { key: 'eskiz', plan: 'eskiz', cat: 'chat', name: 'Eskiz SMS', icon: 'fas fa-sms', color: '#8B5CF6', desc: 'Mijozlarga SMS va ommaviy xabarlar' },
  { key: 'ai', plan: 'ai', cat: 'ai', name: 'AI model', icon: 'fas fa-brain', color: '#7C3AED', desc: "Chat yordamchisi va qo'ng'iroq tahlili" },
  { key: 'instagramAi', plan: 'ai', cat: 'ai', name: 'Instagram AI yordamchi', icon: 'fas fa-magic', color: '#DB2777', desc: 'Direct xabarlariga avtomatik javob' },
  { key: 'onec', plan: 'onec', cat: 'finance', name: '1C:Enterprise', icon: 'fas fa-calculator', color: '#DC2626', desc: 'Mahsulot va qoldiqlar 1C bilan almashinadi' }
];

const CATEGORIES = [
  { key: 'chat', name: 'Xabarlar' },
  { key: 'phone', name: 'Telefoniya' },
  { key: 'leads', name: 'Lead manbalari' },
  { key: 'ai', name: 'AI' },
  { key: 'finance', name: 'Hisob' }
];

const has = (v) => !!(v && String(v).trim());

/**
 * @param {object} p
 * @param {number} p.tenantId
 * @param {object} p.company   getCompanySettings() natijasi (sirlar ochilgan)
 * @param {object} [p.verify]  { wazzup(key), moizvonki(company) } — jonli tekshiruv (ixtiyoriy)
 */
async function buildOverview({ tenantId, company, verify = {} }) {
  const c = company || {};
  const igTok = (c.instagramAccessToken || '').trim();
  // Wazzup kaliti qat'iy 32 belgi (settings.js integrations-status bilan bir xil qoida)
  const wazzupKey = c.wazzupApiKey || (igTok.length === 32 ? igTok : null);
  const aiActive = c.aiDeepseekKey || process.env.DEEPSEEK_API_KEY ? 'DeepSeek'
    : c.aiXaiKey || process.env.XAI_API_KEY ? 'Grok (xAI)'
    : c.aiOpenaiKey || process.env.OPENAI_API_KEY ? 'OpenAI'
    : c.aiClaudeKey || process.env.ANTHROPIC_API_KEY ? 'Claude'
    : c.aiGeminiKey || process.env.GEMINI_API_KEY ? 'Gemini' : null;

  const plan = (name) => edition.hasIntegration(name);
  const list = CATALOG.filter(i => plan(i.plan));
  const want = new Set(list.map(i => i.key));

  // Faqat kerakli so'rovlar (tarifda bor integratsiyalar uchun)
  const [yuboramanSeen, oneCMaps, wz, mz] = await Promise.all([
    want.has('yuboraman') ? prisma.activityLog.count({ where: { tenantId, action: { not: 'integration_request' }, details: { contains: 'yuboraman', mode: 'insensitive' } } }).catch(() => 0) : 0,
    want.has('onec') ? prisma.oneCProductMap.count({ where: { tenantId } }).catch(() => 0) : 0,
    want.has('wazzup') && wazzupKey && verify.wazzup ? verify.wazzup(wazzupKey).catch(() => ({})) : {},
    want.has('moizvonki') && verify.moizvonki ? verify.moizvonki(c).catch(() => ({})) : {}
  ]);

  const st = {
    instagram: { on: has(c.instagramAccessToken) && has(c.instagramPageId) && igTok.length !== 32, detail: has(c.instagramPageId) ? 'Sahifa ulangan' : '' },
    telegramAccount: { on: has(c.telegramSessionString), detail: has(c.telegramPhone) ? 'Profil ulangan' : '' },
    telegramBot: { on: has(process.env.TELEGRAM_BOT_TOKEN), detail: 'Bot sozlangan' },
    wazzup: { on: !!wazzupKey, verified: wz.verified, error: wz.verifyError || wz.error },
    umnico: { on: has(c.umnicoApiToken) },
    moizvonki: { on: has(c.moizvonkiSubdomain) && has(c.moizvonkiApiKey) && has(c.moizvonkiUserName), verified: mz.verified, error: mz.verifyError || mz.error, detail: has(c.moizvonkiSubdomain) ? c.moizvonkiSubdomain : '' },
    sip: { on: has(c.telephonyProvider) && (has(c.telephonyApiKey) || has(c.telephonyDomain)), detail: has(c.telephonyProvider) ? c.telephonyProvider : '' },
    yuboraman: { on: has(process.env.YUBORAMAN_SECRET_TOKEN) || yuboramanSeen > 0, detail: yuboramanSeen > 0 ? 'Leadlar kelmoqda' : '' },
    website: { on: has(c.siteFormKey), error: c.siteFormLastError || null, detail: has(c.siteFormDomains) ? String(c.siteFormDomains).split(/[\s,]+/).filter(Boolean)[0] : '' },
    eskiz: { on: has(c.eskizEmail) && (has(c.eskizPassword) || has(c.eskizToken)), detail: has(c.eskizSender) ? 'Jo\'natuvchi: ' + c.eskizSender : '' },
    ai: { on: !!aiActive, detail: aiActive ? 'Faol: ' + aiActive : '' },
    instagramAi: { on: !!c.instagramAiEnabled, detail: c.instagramAiEnabled ? 'Avto-javob yoqilgan' : '' },
    onec: { on: oneCMaps > 0, detail: oneCMaps > 0 ? `${oneCMaps} ta mahsulot bog'langan` : '' }
  };

  const items = list.map(i => {
    const s = st[i.key] || {};
    let health = 'off';
    if (s.on) health = (s.verified === false || s.error) ? 'warn' : 'ok';
    return {
      key: i.key, name: i.name, cat: i.cat, icon: i.icon, color: i.color, desc: i.desc,
      connected: !!s.on, health,
      detail: s.on ? (s.detail || '') : '',
      problem: s.on && health === 'warn' ? String(s.error || 'Ulanish tekshiruvdan o\'tmadi').slice(0, 160) : null,
      href: '/integrations#intg-' + i.key
    };
  });

  const usedCats = new Set(items.map(i => i.cat));
  return {
    items,
    categories: CATEGORIES.filter(cat => usedCats.has(cat.key)),
    connected: items.filter(i => i.connected).length
  };
}

module.exports = { buildOverview, CATALOG, CATEGORIES };
