// QUVUR: muddati o'tgan nasiya uchun avtomatik SMS (Eskiz.uz) va kunlik Telegram dayjesti.
// Provayder: `provider.send(phone, text)` interfeysi — Eskiz (src/services/eskiz.js) standart; almashtirish uchun setProvider().
const prisma = require('../../config/database');
const eskiz = require('../eskiz');
const sched = require('../nasiyaSchedule');
const settings = require('./settings');
const sales = require('./sales');
const { notify } = require('./notify');
const { fmtMoney, normPhone, ymd, addDays, dateStr, round2 } = require('./util');

const EPS = 0.5;

// Standart provayder: Eskiz (kalitlar Selo → Integratsiyalar sahifasidan)
const eskizProvider = (tenantId) => ({
  name: 'eskiz',
  send: async (phone, text) => { const r = await eskiz.sendSms(tenantId, { phone, text }); return { id: (r && (r.id || r.providerId)) || null }; },
});
let override = null; // test uchun
const setProvider = (p) => { override = p; };
const providerFor = (tenantId) => override || eskizProvider(tenantId);

const render = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

// Bitta SMS: natija (yuborildi / xato) SmsMessage tarixiga yoziladi
async function sendLogged(tenantId, { clientId, installmentId, phone, text }) {
  const norm = normPhone(phone);
  const base = { tenantId, clientId: clientId || null, installmentId: installmentId || null, text, phone: norm || String(phone || '') };
  try {
    if (!norm) throw new Error("Telefon raqami noto'g'ri yoki yo'q");
    const prov = providerFor(tenantId);
    const r = await prov.send(norm, text);
    await prisma.smsMessage.create({ data: { ...base, status: 'sent', providerId: r && r.id ? String(r.id) : null } });
    return true;
  } catch (e) {
    await prisma.smsMessage.create({ data: { ...base, status: 'failed', error: String(e.message || e).slice(0, 480) } });
    return false;
  }
}

// To'lov sanasidan keyin (sozlanadigan kun) to'lanmagan nasiyalarga bir martadan SMS
async function runOverdueSms(tenantId, today = ymd()) {
  const s = await settings.all(tenantId);
  if (s.sms_enabled !== 'true') return { skipped: true, sent: 0, failed: 0 };
  const daysAfter = Number(s.sms_days_after) || 1;
  const limit = addDays(today, -daysAfter); // dueDate <= bugun - N kun
  const rows = await prisma.installment.findMany({
    where: { tenantId, smsSentAt: null, paid: false, dueDate: { lte: new Date(limit + 'T23:59:59Z') },
      deal: { status: 'won', pipeLines: { some: {} }, clientId: { not: null } } },
    include: { deal: { select: { client: { select: { id: true, name: true, phone: true, smsOptOut: true } } } } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  });
  let sent = 0, failed = 0;
  for (const i of rows) {
    const left = sched.leftOf(i);
    if (left <= EPS) continue;
    const c = i.deal.client;
    if (!c) continue;
    const text = render(s.sms_template, { ism: c.name, summa: fmtMoney(left), sana: dateStr(i.dueDate), kompaniya: s.company_name });
    const ok = await sendLogged(tenantId, { clientId: c.id, installmentId: i.id, phone: c.phone, text });
    if (ok) { sent++; await prisma.installment.update({ where: { id: i.id }, data: { smsSentAt: new Date() } }); } else failed++;
  }
  return { sent, failed };
}

// Kunlik dayjest: muddati o'tgan qarzlar → Telegram (kim oladi — Sozlamalarda)
async function sendOverdueDigest(tenantId, today = ymd()) {
  const d = await sales.debtors(tenantId, today);
  if (!d.overdue.length) return 0;
  const lines = d.overdue.slice(0, 40).map((c, n) => `${n + 1}. ${c.name} — ${fmtMoney(c.overdue)} so'm`);
  return notify(tenantId, 'OVERDUE_DIGEST', `📋 Muddati o'tgan qarzlar (${d.overdue.length} ta)\nJami: ${fmtMoney(d.overdueTotal)} so'm\n\n${lines.join('\n')}`);
}

// Har daqiqada chaqiriladi: sozlangan soatda kuniga bir marta
const lastRun = {};
async function tick(tenantId = 1, now = new Date()) {
  const s = await settings.all(tenantId);
  const today = ymd(now);
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tashkent', hour: '2-digit', minute: '2-digit' });
  const due = (job, at) => {
    const key = `${tenantId}:${job}`;
    if (lastRun[key] === today || hhmm < at) return false;
    lastRun[key] = today;
    return true;
  };
  if (due('sms', s.sms_send_time || '10:00')) await runOverdueSms(tenantId, today).catch((e) => console.error('[pipe.sms]', e.message));
  if (due('digest', s.digest_time || '09:00')) await sendOverdueDigest(tenantId, today).catch((e) => console.error('[pipe.digest]', e.message));
}

module.exports = { setProvider, sendLogged, runOverdueSms, sendOverdueDigest, tick, render };
