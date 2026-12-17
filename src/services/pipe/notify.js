// QUVUR: Telegram xabarlari. Kim qaysi xabarni olishi PipeNotifyRecipient'dan.
// Bot tokeni: TELEGRAM_BOT_TOKEN (.env) yoki Selo'ning "Kunlik hisobot" boti (Sozlamalarda saqlangan, shifrlangan).
const prisma = require('../../config/database');
const secretBox = require('../../utils/secretBox');
const { fmtMoney } = require('./util');

const EVENTS = {
  PAYMENT: 'Pul tushganda',
  LOW_STOCK: 'Minimal qoldiqdan kamayganda',
  OVERDUE_DIGEST: "Qarz muddati o'tganlar (kunlik dayjest)",
};
const METHOD_LABEL = { naqd: 'Naqd', karta: 'Karta', otkazma: "O'tkazma", cash: 'Naqd', card: 'Karta', transfer: "O'tkazma" };

let transport = null; // test: async (chatId, text, extra) => {}
const outbox = [];
const setTransport = (fn) => { transport = fn; };

async function tokenFor(tenantId) {
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN;
  const row = await prisma.companySettings.findFirst({ where: { tenantId }, select: { dailyReportBotToken: true } });
  if (row && row.dailyReportBotToken) { try { return secretBox.open(row.dailyReportBotToken); } catch (_) { /* shifr ochilmadi */ } }
  return null;
}

async function tgApi(tenantId, method, body) {
  const token = await tokenFor(tenantId);
  if (!token) throw new Error('Telegram bot tokeni kiritilmagan');
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(35000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.description || `Telegram xatosi (${res.status})`);
  return data.result;
}

async function send(tenantId, chatId, text, extra = {}) {
  outbox.push({ chatId, text, at: new Date() });
  if (outbox.length > 200) outbox.shift();
  if (transport) return transport(chatId, text, extra);
  return tgApi(tenantId, 'sendMessage', { chat_id: chatId, text, ...extra });
}

async function notify(tenantId, event, text) {
  const rows = await prisma.pipeNotifyRecipient.findMany({ where: { tenantId, isActive: true, deletedAt: null } });
  let sent = 0;
  for (const r of rows) {
    if (!r.events.split(',').map((s) => s.trim()).includes(event)) continue;
    try { await send(tenantId, r.chatId, text); sent++; }
    catch (e) { console.error(`[pipe.notify] ${r.name}: ${e.message}`); }
  }
  return sent;
}

const notifyPayment = (tenantId, { clientName, amount, method }) => notify(tenantId, 'PAYMENT',
  `💰 Pul tushdi\nKlient: ${clientName || 'Chakana'}\nSumma: ${fmtMoney(amount)} so'm\nTo'lov turi: ${METHOD_LABEL[method] || method}`);

// Minimal qoldiqdan tushganda bir marta ogohlantiradi; qoldiq tiklansa qayta yoqiladi.
async function checkLowStock(tenantId, productIds) {
  if (!productIds || !productIds.length) return;
  const rows = await prisma.pipeProduct.findMany({ where: { tenantId, id: { in: productIds }, deletedAt: null } });
  for (const p of rows) {
    if (p.minStock > 0 && p.stock <= p.minStock && !p.lowAlerted) {
      await prisma.pipeProduct.update({ where: { id: p.id }, data: { lowAlerted: true } });
      await notify(tenantId, 'LOW_STOCK', `⚠️ Qoldiq kam: ${p.name}\nQoldiq: ${p.stock} ${p.unit}\nMinimal: ${p.minStock} ${p.unit}`);
    } else if (p.lowAlerted && p.stock > p.minStock) {
      await prisma.pipeProduct.update({ where: { id: p.id }, data: { lowAlerted: false } });
    }
  }
}

module.exports = { EVENTS, METHOD_LABEL, setTransport, outbox, send, tgApi, tokenFor, notify, notifyPayment, checkLowStock };
