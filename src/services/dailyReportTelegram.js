/**
 * KUNLIK HISOBOT → TELEGRAM
 * ═══════════════════════════════════════════════════════════════
 * Rahbar kun oxirida telefonida o'qiydi: nechta lid tushdi, nechtasi bilan
 * ishlandi, har bir operator qachon keldi, qancha ishladi, nechta mijoz
 * bilan gaplashdi.
 *
 *   • Bot — admin @BotFather'da yaratgan o'z boti; tokeni Sozlamalarda
 *     kiritiladi va secretBox bilan shifrlab saqlanadi (brauzerga qaytmaydi).
 *   • Chat — admin botga /start yozadi (yoki botni guruhga qo'shadi), so'ng
 *     "Chatni aniqlash" — getUpdates orqali chat ro'yxati chiqadi.
 *   • Yuborish — tugma bilan yoki har kuni belgilangan soatda (Toshkent)
 *     avtomatik (backgroundJobs; bir kunda bir marta — lastSentDate).
 */
const prisma = require('../config/database');
const edition = require('../config/edition');
const secretBox = require('../utils/secretBox');
const dailyReport = require('./dailyReport');

const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const OYLAR = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];

class TgError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true; }
}

const DEFAULTS = { enabled: false, chatId: null, chatTitle: null, time: '19:00', botName: null, lastSentDate: null };

function parseCfg(raw) {
  let p = {};
  try { p = raw ? JSON.parse(raw) : {}; } catch (_) { p = {}; }
  const c = { ...DEFAULTS };
  if (p && typeof p === 'object') {
    c.enabled = p.enabled === true;
    c.chatId = (typeof p.chatId === 'string' || typeof p.chatId === 'number') && /^-?\d{3,20}$/.test(String(p.chatId)) ? String(p.chatId) : null;
    c.chatTitle = typeof p.chatTitle === 'string' ? p.chatTitle.slice(0, 120) : null;
    c.time = TIME_RE.test(p.time) ? p.time : DEFAULTS.time;
    c.botName = typeof p.botName === 'string' ? p.botName.slice(0, 64) : null;
    c.lastSentDate = /^\d{4}-\d{2}-\d{2}$/.test(p.lastSentDate || '') ? p.lastSentDate : null;
  }
  return c;
}

async function loadRow(tenantId) {
  return prisma.companySettings.findFirst({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true, dailyReportBotToken: true, dailyReportTelegram: true } });
}

async function saveRow(tenantId, data) {
  const row = await loadRow(tenantId);
  if (row) await prisma.companySettings.update({ where: { id: row.id }, data });
  else await prisma.companySettings.create({ data: { tenantId, ...data } });
}

function tokenOf(row) {
  if (!row || !row.dailyReportBotToken) return null;
  try { return secretBox.open(row.dailyReportBotToken); } catch (_) { return null; }
}

/** Brauzer uchun holat — token QIYMATI qaytmaydi. */
async function getStatus(tenantId) {
  const row = await loadRow(tenantId);
  const cfg = parseCfg(row && row.dailyReportTelegram);
  const token = tokenOf(row);
  return { ...cfg, tokenSaved: !!token, tokenHint: token ? '••••' + token.slice(-4) : null };
}

// ── Telegram API ──
async function tg(token, method, body) {
  let res, data;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000)
    });
    data = await res.json().catch(() => ({}));
  } catch (e) {
    throw new TgError("Telegramga ulanib bo'lmadi — internetni tekshiring", 502);
  }
  if (!data || data.ok !== true) {
    const d = String((data && data.description) || '');
    if (res && res.status === 401) throw new TgError("Bot tokeni noto'g'ri yoki bekor qilingan");
    if (/chat not found/i.test(d)) throw new TgError("Chat topilmadi — botga /start yozing yoki botni guruhga qo'shing");
    if (/bot was blocked|kicked/i.test(d)) throw new TgError("Bot bloklangan yoki guruhdan chiqarilgan");
    if (/webhook is active/i.test(d)) throw new TgError("Bu botda webhook ulangan — hisobot uchun alohida bot yarating (@BotFather)");
    throw new TgError('Telegram xatosi: ' + d.slice(0, 160));
  }
  return data.result;
}

/** Sozlamani saqlash (token, chat, vaqt, yoqilgan). Token berilsa — tekshiriladi (getMe). */
async function saveSettings(tenantId, input) {
  const b = input && typeof input === 'object' ? input : {};
  const row = await loadRow(tenantId);
  const cfg = parseCfg(row && row.dailyReportTelegram);
  const data = {};

  if (typeof b.token === 'string' && b.token.trim()) {
    const token = b.token.trim();
    if (!TOKEN_RE.test(token)) throw new TgError("Bot tokeni formati noto'g'ri (masalan 123456789:AA...)");
    const me = await tg(token, 'getMe');
    data.dailyReportBotToken = secretBox.seal(token);
    cfg.botName = me && me.username ? '@' + me.username : null;
    // Yangi bot — eski chat unga tegishli emas
    if (tokenOf(row) !== token) { cfg.chatId = null; cfg.chatTitle = null; }
  }
  if (b.chatId !== undefined) {
    if (b.chatId === null || b.chatId === '') { cfg.chatId = null; cfg.chatTitle = null; }
    else if (/^-?\d{3,20}$/.test(String(b.chatId))) { cfg.chatId = String(b.chatId); cfg.chatTitle = typeof b.chatTitle === 'string' ? b.chatTitle.slice(0, 120) : cfg.chatTitle; }
    else throw new TgError("Chat ID noto'g'ri");
  }
  if (b.time !== undefined) {
    if (!TIME_RE.test(b.time)) throw new TgError("Vaqt formati noto'g'ri (masalan 19:00)");
    cfg.time = b.time;
  }
  if (b.enabled !== undefined) cfg.enabled = b.enabled === true;
  if (cfg.enabled && (!cfg.chatId || !(data.dailyReportBotToken || tokenOf(row)))) {
    throw new TgError('Avtomatik yuborish uchun bot va chatni ulang');
  }
  data.dailyReportTelegram = JSON.stringify(cfg);
  await saveRow(tenantId, data);
  return getStatus(tenantId);
}

/** Botga yozgan / bot qo'shilgan chatlar (getUpdates) — tanlash uchun. */
async function findChats(tenantId) {
  const token = tokenOf(await loadRow(tenantId));
  if (!token) throw new TgError('Avval bot tokenini saqlang');
  const updates = await tg(token, 'getUpdates', { limit: 100, allowed_updates: ['message', 'my_chat_member', 'channel_post'] });
  const chats = new Map();
  for (const u of updates || []) {
    const c = (u.message && u.message.chat) || (u.my_chat_member && u.my_chat_member.chat) || (u.channel_post && u.channel_post.chat);
    if (!c || chats.has(String(c.id))) continue;
    const title = c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? '@' + c.username : String(c.id));
    chats.set(String(c.id), { id: String(c.id), title, type: c.type });
  }
  return [...chats.values()];
}

// ── Matn ──
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const dur = (sec) => {
  const m = Math.round((Number(sec) || 0) / 60);
  if (m < 60) return m + ' daq';
  return Math.floor(m / 60) + ' soat' + (m % 60 ? ' ' + (m % 60) + ' daq' : '');
};
const hm = (d) => d ? new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' }) : null;
const sana = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return `${d}-${OYLAR[m - 1]}, ${y}`; };

/** Hisobotdan Telegram xabari (HTML). Qisqa: rahbar telefonda bir qarashda o'qiydi. */
function formatMessage(r) {
  const t = r.totals;
  const open = r.stages.filter(s => !s.outcome);
  const sumM = open.reduce((n, s) => n + s.morning, 0), sumE = open.reduce((n, s) => n + s.evening, 0);
  // Operatorlar — asosiy qism; administrator oxirida, qisqa bitta qatorda
  const ops = r.operators.filter(o => o.role !== 'admin');
  const admins = r.operators.filter(o => o.role === 'admin' && (o.actions || o.presence));
  const ishi = (o) => {
    const parts = [];
    if (o.stageChanges) parts.push(`${o.stageChanges} bosqich`);
    if (o.comments) parts.push(`${o.comments} izoh`);
    if (o.calls) parts.push(`${o.calls} qo'ng'iroq (${o.callsAnswered} javob)`);
    if (o.tasks) parts.push(`${o.tasks} vazifa`);
    return parts;
  };

  const L = [
    '📊 <b>KUNLIK HISOBOT</b>',
    `🗓 ${esc(sana(r.date))}` + (r.isToday ? ` · ${esc(hm(r.until))} holatiga` : ''),
    '',
    '<b>📈 Kun natijasi</b>',
    `📥 Yangi lidlar: <b>${t.newLeads}</b>`,
    `🤝 Ishlangan mijozlar: <b>${t.workedLeads}</b>`,
    `✅ Zakaz: <b>${t.won}</b>   ❌ Otkaz: <b>${t.lost}</b>`,
    `🗂 Ishdagi lidlar: ertalab <b>${sumM}</b> → ${r.isToday ? 'hozir' : 'kechqurun'} <b>${sumE}</b>`,
    '',
    '<b>👥 Operatorlar</b>'
  ];
  if (!ops.length) L.push('— operator yo\'q');
  let n = 0;
  for (const o of ops) {
    const p = o.presence;
    if (!p && !o.actions) { L.push('', `⚪ <b>${esc(o.name)}</b> — bugun kirmagan`); continue; }
    n++;
    const holat = p && p.online ? '🟢 onlayn' : p && r.isToday ? '⚫ chiqib ketgan' : '';
    L.push('', `<b>${n}. ${esc(o.name)}</b>` + (holat ? '  ' + holat : ''));
    L.push(o.workedLeads ? `   🤝 <b>${o.workedLeads} mijoz</b> bilan ishladi` : '   ⚠️ <b>Lid bilan ishlamadi</b>');
    if (p) {
      L.push(`   🕘 Keldi ${esc(hm(p.firstLogin))}` + (p.online ? ' · hozir ishda' : ` · oxirgi faollik ${esc(hm(p.lastSeen))}`));
      L.push(`   ⏱ Onlayn ${esc(dur(p.onlineSec))}` + (p.idleSec >= 600 ? ` · tanaffus ${esc(dur(p.idleSec))}` : ''));
    }
    const parts = ishi(o);
    if (parts.length) L.push('   📋 ' + parts.join(' · '));
    if (o.won || o.lost) L.push(`   🏁 ✅ ${o.won} zakaz · ❌ ${o.lost} otkaz`);
  }

  if (admins.length) {
    L.push('', '<i>👔 Administrator</i>');
    for (const o of admins) {
      const parts = [o.workedLeads ? `${o.workedLeads} mijoz` : null, ...ishi(o)].filter(Boolean);
      L.push(`   ${esc(o.name)} — ${parts.length ? parts.join(' · ') : 'faollik yo\'q'}`);
    }
  }

  // Xulosa: kim oldinda, kimga e'tibor kerak
  const top = ops.filter(o => o.workedLeads > 0)[0];
  const diqqat = [
    ...ops.filter(o => o.presence && !o.workedLeads).map(o => `${esc(o.name)} — lid bilan ishlamadi`),
    ...ops.filter(o => !o.presence && !o.actions).map(o => `${esc(o.name)} — bugun kirmagan`)
  ];
  if (top || diqqat.length) {
    L.push('', '➖➖➖➖➖➖');
    if (top) L.push(`🏆 Eng faol: <b>${esc(top.name)}</b> — ${top.workedLeads} mijoz`);
    if (diqqat.length) L.push(`⚠️ E'tibor: ${diqqat.join('; ')}`);
  }
  return L.join('\n').slice(0, 4000);
}

/** Hisobotni yuboradi. @returns {{ok:true, date, chatTitle}} */
async function send(tenantId, { date, now } = {}) {
  const row = await loadRow(tenantId);
  const token = tokenOf(row);
  const cfg = parseCfg(row && row.dailyReportTelegram);
  if (!token) throw new TgError('Avval bot tokenini saqlang');
  if (!cfg.chatId) throw new TgError('Avval chatni tanlang');
  const report = await dailyReport.build(tenantId, { date, now });
  await tg(token, 'sendMessage', { chat_id: cfg.chatId, text: formatMessage(report), parse_mode: 'HTML', disable_web_page_preview: true });
  return { ok: true, date: report.date, chatTitle: cfg.chatTitle };
}

/**
 * Avtomatik yuborish: vaqti kelgan va bugun hali yuborilmagan kompaniyalarga.
 * Bir kunda bir marta: lastSentDate avval yoziladi (ikki nusxa bir vaqtda
 * ishlasa ham ikki marta ketmasin — shartli yangilash).
 */
async function runScheduled({ now = new Date() } = {}) {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
  const hhmm = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' });
  const rows = await prisma.companySettings.findMany({
    where: { dailyReportTelegram: { not: null }, dailyReportBotToken: { not: null } },
    select: { id: true, tenantId: true, dailyReportTelegram: true, tenant: { select: { id: true, plan: true, trialEndsAt: true, isDemo: true } } }
  });
  const sent = [];
  for (const row of rows) {
    // Tarif tenantning o'zidan (Tenant.plan) — modul yo'q tarifga hisobot ketmaydi
    if (!edition.hasModule('dailyReport', row.tenant)) continue;
    const cfg = parseCfg(row.dailyReportTelegram);
    if (!cfg.enabled || !cfg.chatId || cfg.lastSentDate === today || hhmm < cfg.time) continue;
    const claimed = await prisma.companySettings.updateMany({
      where: { id: row.id, dailyReportTelegram: row.dailyReportTelegram },
      data: { dailyReportTelegram: JSON.stringify({ ...cfg, lastSentDate: today }) }
    });
    if (!claimed.count) continue;   // boshqa nusxa ulgurdi
    try {
      await send(row.tenantId, { now });
      sent.push(row.tenantId);
      console.log(`[Kunlik hisobot] Telegramga yuborildi (tenant ${row.tenantId}, ${today})`);
    } catch (e) {
      console.error(`[Kunlik hisobot] Telegramga yuborib bo'lmadi (tenant ${row.tenantId}):`, e.message);
      // Tarmoq xatosi — keyingi tekshiruvda qayta uriniladi; sozlama xatosi
      // (token/chat) — bugun qayta urinilmaydi (har 5 daqiqada xato yozmasin)
      if (e.status === 502) {
        await prisma.companySettings.updateMany({ where: { id: row.id }, data: { dailyReportTelegram: JSON.stringify({ ...cfg, lastSentDate: cfg.lastSentDate }) } }).catch(() => {});
      }
    }
  }
  return sent;
}

module.exports = { getStatus, saveSettings, findChats, send, formatMessage, runScheduled, parseCfg, TgError };
