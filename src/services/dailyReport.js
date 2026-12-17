/**
 * KUNLIK HISOBOT — "kun bo'yi nima bo'ldi" (Tahlil sahifasi pastida)
 * ═══════════════════════════════════════════════════════════════
 * Rahbar bir qarashda ko'radi:
 *   • har bir bosqichda TONGDA (00:00) nechta lid bor edi va KECHQURUN
 *     (kun oxiri yoki hozir) nechta qoldi; kun davomida nechta kirdi/chiqdi;
 *   • kun davomida nechta lid bilan ishlandi, nechta yangi lid keldi,
 *     nechta zakaz/otkaz bo'ldi;
 *   • har bir xodim: nechta lid bilan ishladi, bosqich o'zgartirdi,
 *     qo'ng'iroq qildi, izoh yozdi, vazifa bajardi; ish vaqti (birinchi va
 *     oxirgi harakat);
 *   • mijozlar fikri: sdelkaga yozilgan izohlar va qo'ng'iroqlarning AI
 *     xulosasi;
 *   • bitta xodimning kun tarixi (vaqt bo'yicha har bir harakati).
 *
 * "Ishlangan lid" — xodim shu kuni TEGGAN sdelka: bosqichini o'zgartirdi,
 * izoh yozdi, qo'ng'iroq qildi yoki unga bog'liq vazifani bajardi.
 *
 * Tongdagi holat bosqichlar tarixidan ORQAGA qarab tiklanadi: lidning
 * T paytdagi bosqichi = T dan keyingi eng birinchi o'zgarishning "qayerdan"
 * bosqichi (o'zgarish bo'lmasa — hozirgi bosqichi). Shu tufayli faqat
 * kundan keyingi tarix o'qiladi, butun tarix emas. Yopilgan oy (Tarix)
 * sdelkalari ham hisobga olinadi — o'tgan kunlar ham to'g'ri chiqadi.
 *
 * Vaqt — Toshkent (server TZ=Asia/Tashkent).
 */
const prisma = require('../config/database');

const ALL = prisma.ALL_PERIODS;
const COMMENT_ACTION = "Izoh qo'shildi";
const FEEDBACK_LIMIT = 100;
const CLIENTS_LIMIT = 300;
const RECENT_DAYS = 14;   // "faollik yo'q" faqat yaqinda lid bilan ishlaganlar uchun
const TIMELINE_LIMIT = 400;

class ReportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true; }
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "YYYY-MM-DD" (yoki bo'sh — bugun) → kun chegaralari. Kelajak kuni rad etiladi. */
function dayRange(dateStr, now = new Date()) {
  let y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  if (dateStr) {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).trim());
    if (!mm) throw new ReportError("Sana formati noto'g'ri (YYYY-MM-DD)");
    y = Number(mm[1]); m = Number(mm[2]) - 1; d = Number(mm[3]);
  }
  const start = new Date(y, m, d, 0, 0, 0, 0);
  if (isNaN(start.getTime()) || start.getMonth() !== m || start.getDate() !== d) throw new ReportError("Sana noto'g'ri");
  if (start > now) throw new ReportError("Kelajak kuni uchun hisobot yo'q");
  const end = new Date(y, m, d, 23, 59, 59, 999);
  const isToday = end >= now;
  return { date: ymd(start), start, end, until: isToday ? now : end, isToday };
}

// Natija — bosqich sozlamasidagi "Yutilgan/Yo'qotilgan" belgisidan. `kind`ga
// qaralmaydi: eski bazalarda u nomdan taxmin qilingan ("90% Zakaz" → won).
const stageOutcome = (st) => {
  if (!st) return null;
  if (st.isWon || st.statusType === 'won') return 'won';
  if (st.isLost || st.statusType === 'lost') return 'lost';
  return null;
};

const userName = (u) => (u && (u.fullName || u.name || u.email)) || 'Xodim';
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const answered = (c) => (c.duration || 0) > 0 && !['missed', 'busy', 'failed', 'rejected'].includes(String(c.status || '').toLowerCase());

/** Bir kunning barcha harakatlari (hisobot ham, kun tarixi ham shundan quriladi). */
async function loadDay(tenantId, start, until) {
  const inDay = { gte: start, lte: until };
  const [stages, history, comments, calls, tasks, newDeals] = await Promise.all([
    prisma.pipelineStage.findMany({
      where: { tenantId },
      select: { id: true, name: true, color: true, order: true, kind: true, isWon: true, isLost: true, statusType: true, pipelineId: true }
    }),
    // Kundan KEYINGI barcha o'zgarishlar ham kerak — tongdagi holatni tiklash uchun
    prisma.dealStageHistory.findMany({
      where: { tenantId, changedAt: { gte: start } },
      select: { id: true, dealId: true, fromStageId: true, toStageId: true, changedById: true, changedAt: true },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }]
    }),
    prisma.activityLog.findMany({
      where: { tenantId, action: COMMENT_ACTION, createdAt: inDay },
      select: { id: true, dealId: true, userId: true, details: true, createdAt: true },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.callLog.findMany({
      where: { tenantId, createdAt: inDay },
      select: {
        id: true, dealId: true, managerId: true, type: true, status: true, duration: true, createdAt: true, clientName: true,
        fromNumber: true, toNumber: true, aiSummary: true, aiCustomerSummary: true, aiSentiment: true, clientId: true
      },
      orderBy: { createdAt: 'asc' }
    }),
    prisma.task.findMany({
      where: { tenantId, ...ALL, completed: true, completedAt: inDay },
      select: { id: true, dealId: true, assignedToId: true, title: true, result: true, completedAt: true, actionType: true },
      orderBy: { completedAt: 'asc' }
    }),
    prisma.deal.findMany({ where: { tenantId, ...ALL, createdAt: inDay }, select: { id: true, managerId: true, source: true } })
  ]);
  return { stages, history, dayHistory: history.filter(h => h.changedAt <= until), comments, calls, tasks, newDeals };
}

/** Sdelka id → { client, stage } (izoh/qo'ng'iroq/kun tarixi uchun) */
async function dealInfo(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const rows = await prisma.deal.findMany({
    where: { tenantId, ...ALL, id: { in: list } },
    select: { id: true, productName: true, stageId: true, archivedStageName: true, client: { select: { name: true, phone: true } } }
  });
  return new Map(rows.map(r => [r.id, r]));
}

/**
 * Kunlik hisobot.
 * @param {number} tenantId
 * @param {{date?:string, pipelineId?:number, now?:Date}} opts
 */
async function build(tenantId, { date, pipelineId, now = new Date() } = {}) {
  const day = dayRange(date, now);
  const { start, until } = day;

  const pipelines = await prisma.pipeline.findMany({ where: { tenantId }, select: { id: true, name: true, isDefault: true }, orderBy: { id: 'asc' } });
  const pid = Number(pipelineId) && pipelines.some(p => p.id === Number(pipelineId))
    ? Number(pipelineId)
    : ((pipelines.find(p => p.isDefault) || pipelines[0] || {}).id || null);

  // Yaqinda (oxirgi 2 hafta) lid bilan ishlagan yoki ochiq lidi bor xodimlar —
  // bugun harakatsiz bo'lsa "faollik yo'q" deb ko'rsatiladi. Reklamachi,
  // targetolog kabi lid bilan ishlamaydigan akkauntlar ro'yxatni to'ldirmasin.
  const since = new Date(start.getTime() - RECENT_DAYS * 86400000);
  const recentQ = Promise.all([
    prisma.dealStageHistory.findMany({ where: { tenantId, changedAt: { gte: since, lt: start }, changedById: { not: null } }, select: { changedById: true }, distinct: ['changedById'] }),
    prisma.activityLog.findMany({ where: { tenantId, action: COMMENT_ACTION, createdAt: { gte: since, lt: start }, userId: { not: null } }, select: { userId: true }, distinct: ['userId'] }),
    prisma.callLog.findMany({ where: { tenantId, createdAt: { gte: since, lt: start }, managerId: { not: null } }, select: { managerId: true }, distinct: ['managerId'] }),
    prisma.deal.findMany({ where: { tenantId, managerId: { not: null } }, select: { managerId: true }, distinct: ['managerId'] })
  ]).then(([a, b, c, d]) => new Set([...a.map(x => x.changedById), ...b.map(x => x.userId), ...c.map(x => x.managerId), ...d.map(x => x.managerId)]));

  const [D, users, deals, recent, sessions] = await Promise.all([
    loadDay(tenantId, start, until),
    prisma.user.findMany({ where: { tenantId }, select: { id: true, fullName: true, name: true, email: true, role: true, isActive: true }, orderBy: { id: 'asc' } }),
    // Kun oxirigacha yaratilgan barcha lidlar (yopilgan oylar ham)
    prisma.deal.findMany({ where: { tenantId, ...ALL, createdAt: { lte: until } }, select: { id: true, stageId: true, createdAt: true } }),
    recentQ,
    // Davomat: shu kuni qachon keldi, qancha onlayn bo'ldi (activityService signallari)
    prisma.userSessionLog.findMany({
      where: { date: day.date, user: { tenantId } },
      select: { userId: true, firstLogin: true, lastPing: true, activeSeconds: true, idleSeconds: true }
    })
  ]);
  const sessionOf = new Map(sessions.map(x => [x.userId, x]));
  const stageById = new Map(D.stages.map(s => [s.id, s]));

  // ── Bosqichlar: tong va kech ──
  // T paytdagi bosqich = T dan keyingi birinchi o'zgarishning fromStageId'si
  const changesByDeal = new Map();
  for (const h of D.history) {
    if (!changesByDeal.has(h.dealId)) changesByDeal.set(h.dealId, []);
    changesByDeal.get(h.dealId).push(h);
  }
  const stageAt = (deal, t) => {
    const after = (changesByDeal.get(deal.id) || []).find(h => h.changedAt > t);
    return after ? after.fromStageId : deal.stageId;
  };
  const pStages = D.stages.filter(s => s.pipelineId === pid).sort((a, b) => (a.order - b.order) || (a.id - b.id));
  const row = new Map(pStages.map(s => [s.id, { id: s.id, name: s.name, color: s.color || '#94A3B8', outcome: stageOutcome(s), morning: 0, evening: 0, in: 0, out: 0 }]));
  for (const d of deals) {
    if (d.createdAt < start) { const m = row.get(stageAt(d, start)); if (m) m.morning++; }
    const e = row.get(stageAt(d, until)); if (e) e.evening++;
  }
  for (const h of D.dayHistory) {
    if (h.fromStageId === h.toStageId) continue;
    const a = row.get(h.fromStageId); if (a) a.out++;
    const b = row.get(h.toStageId); if (b) b.in++;
  }

  // ── Xodimlar ──
  const per = new Map();
  const P = (uid) => {
    if (!per.has(uid)) per.set(uid, { deals: new Set(), stageChanges: 0, calls: 0, callsAnswered: 0, callSeconds: 0, comments: 0, tasks: 0, won: 0, lost: 0, times: [] });
    return per.get(uid);
  };
  const touched = new Set();
  const wonDeals = new Set(), lostDeals = new Set();
  for (const h of D.dayHistory) {
    const out = stageOutcome(stageById.get(h.toStageId));
    if (out === 'won') wonDeals.add(h.dealId);
    if (out === 'lost') lostDeals.add(h.dealId);
    if (!h.changedById) continue;
    const p = P(h.changedById);
    p.deals.add(h.dealId); touched.add(h.dealId); p.times.push(h.changedAt);
    if (h.fromStageId) p.stageChanges++;
    if (out === 'won') p.won++;
    if (out === 'lost') p.lost++;
  }
  for (const c of D.comments) {
    if (c.dealId) touched.add(c.dealId);
    if (!c.userId) continue;
    const p = P(c.userId); p.comments++; p.times.push(c.createdAt);
    if (c.dealId) p.deals.add(c.dealId);
  }
  for (const c of D.calls) {
    if (c.dealId) touched.add(c.dealId);
    if (!c.managerId) continue;
    const p = P(c.managerId); p.calls++; p.times.push(c.createdAt);
    if (answered(c)) { p.callsAnswered++; p.callSeconds += c.duration || 0; }
    if (c.dealId) p.deals.add(c.dealId);
  }
  for (const t of D.tasks) {
    if (t.dealId) touched.add(t.dealId);
    if (!t.assignedToId) continue;
    const p = P(t.assignedToId); p.tasks++; p.times.push(t.completedAt);
    if (t.dealId) p.deals.add(t.dealId);
  }
  // Harakatsiz xodim faqat yaqinda lid bilan ishlagan bo'lsa ko'rinadi — "bugun ishlamadi"
  const ONLINE_MS = 3.5 * 60 * 1000;
  const operators = users
    .filter(u => per.has(u.id) || (u.isActive !== false && u.role !== 'admin' && (recent.has(u.id) || sessionOf.has(u.id))))
    .map(u => {
      const p = per.get(u.id) || P(u.id);
      const times = p.times.map(t => new Date(t).getTime()).sort((a, b) => a - b);
      const ss = sessionOf.get(u.id);
      const presence = ss ? {
        firstLogin: ss.firstLogin,
        lastSeen: ss.lastPing,
        activeSec: ss.activeSeconds || 0,
        idleSec: ss.idleSeconds || 0,
        onlineSec: (ss.activeSeconds || 0) + (ss.idleSeconds || 0),
        online: day.isToday && (now.getTime() - new Date(ss.lastPing).getTime()) <= ONLINE_MS
      } : null;
      return {
        presence,
        id: u.id, name: userName(u), role: u.role,
        workedLeads: p.deals.size, stageChanges: p.stageChanges,
        calls: p.calls, callsAnswered: p.callsAnswered, callMinutes: Math.round(p.callSeconds / 60),
        comments: p.comments, tasks: p.tasks, won: p.won, lost: p.lost,
        actions: times.length,
        firstAt: times.length ? new Date(times[0]) : null,
        lastAt: times.length ? new Date(times[times.length - 1]) : null
      };
    })
    // Administrator ro'yxatda qoladi, lekin asosiy emas — har doim operatorlardan keyin
    .sort((a, b) => ((a.role === 'admin') - (b.role === 'admin')) || (b.workedLeads - a.workedLeads) || (b.actions - a.actions) || (((b.presence && b.presence.onlineSec) || 0) - ((a.presence && a.presence.onlineSec) || 0)) || a.name.localeCompare(b.name));

  // ── Mijozlar fikri: izohlar + qo'ng'iroqlarning AI xulosasi ──
  const fbCalls = D.calls.filter(c => (c.aiCustomerSummary || c.aiSummary));
  const info = await dealInfo(tenantId, [...D.comments.map(c => c.dealId), ...fbCalls.map(c => c.dealId), ...touched]);
  const nameOf = new Map(users.map(u => [u.id, userName(u)]));
  const dealView = (id) => {
    const d = info.get(id);
    if (!d) return { dealId: id || null, client: null, stage: null };
    const st = stageById.get(d.stageId);
    return { dealId: d.id, client: (d.client && d.client.name) || d.productName || null, stage: st ? st.name : d.archivedStageName };
  };
  const feedback = [
    ...D.comments.map(c => ({
      kind: 'comment', at: c.createdAt, userId: c.userId, user: nameOf.get(c.userId) || null,
      text: clip(c.details, 600), ...dealView(c.dealId)
    })),
    ...fbCalls.map(c => ({
      kind: 'call', at: c.createdAt, userId: c.managerId, user: nameOf.get(c.managerId) || null,
      text: clip(c.aiCustomerSummary || c.aiSummary, 600), sentiment: c.aiSentiment || null,
      ...dealView(c.dealId), client: dealView(c.dealId).client || c.clientName || null
    }))
  ].sort((a, b) => b.at - a.at).slice(0, FEEDBACK_LIMIT);

  // ── Mijozlar holati: bugun ishlangan har bir mijoz — bitta qator ──
  // Bosqich tongda → hozir, oxirgi izoh (bo'lmasa — qo'ng'iroq xulosasi yoki
  // vazifa natijasi), kim va qachon oxirgi marta ishladi.
  const dealById = new Map(deals.map(d => [d.id, d]));
  const acts = new Map();   // dealId → harakatlar
  const push = (dealId, a) => { if (!dealId) return; if (!acts.has(dealId)) acts.set(dealId, []); acts.get(dealId).push(a); };
  for (const h of D.dayHistory) push(h.dealId, { at: h.changedAt, userId: h.changedById });
  for (const c of D.comments) push(c.dealId, { at: c.createdAt, userId: c.userId, note: c.details, src: 'comment' });
  for (const c of D.calls) push(c.dealId, { at: c.createdAt, userId: c.managerId, note: c.aiCustomerSummary || c.aiSummary || null, src: 'call', sentiment: c.aiSentiment || null });
  for (const t of D.tasks) push(t.dealId, { at: t.completedAt, userId: t.assignedToId, note: t.result || null, src: 'task' });
  const stageBrief = (id) => { const st = stageById.get(id); return st ? { name: st.name, color: st.color || '#94A3B8', outcome: stageOutcome(st) } : null; };
  const clients = [...acts.entries()].map(([dealId, list]) => {
    list.sort((a, b) => a.at - b.at);
    const last = list[list.length - 1];
    // Izoh ustun turadi: operatorning o'z so'zi; bo'lmasa qo'ng'iroq xulosasi/vazifa natijasi
    const notes = list.filter(a => a.note);
    const note = [...notes].reverse().find(a => a.src === 'comment') || notes[notes.length - 1] || null;
    const d = dealById.get(dealId);
    const i = info.get(dealId);
    return {
      dealId,
      client: (i && ((i.client && i.client.name) || i.productName)) || null,
      phone: (i && i.client && i.client.phone) || null,
      from: d && d.createdAt < start ? stageBrief(stageAt(d, start)) : null,
      to: d ? stageBrief(stageAt(d, until)) : null,
      isNew: !!(d && d.createdAt >= start),
      note: note ? clip(note.note, 400) : null,
      noteSrc: note ? note.src : null,
      sentiment: note && note.src === 'call' ? note.sentiment : null,
      user: nameOf.get(last.userId) || null,
      userId: last.userId || null,
      users: [...new Set(list.map(a => a.userId).filter(Boolean))],
      lastAt: last.at,
      actions: list.length
    };
  }).sort((a, b) => b.lastAt - a.lastAt).slice(0, CLIENTS_LIMIT);

  const callsAll = D.calls.length;
  return {
    date: day.date, isToday: day.isToday, start, until,
    pipelines: pipelines.map(p => ({ id: p.id, name: p.name })), pipelineId: pid,
    totals: {
      newLeads: D.newDeals.length,
      workedLeads: touched.size,
      stageChanges: D.dayHistory.filter(h => h.fromStageId && h.fromStageId !== h.toStageId).length,
      calls: callsAll,
      callsAnswered: D.calls.filter(answered).length,
      comments: D.comments.length,
      tasks: D.tasks.length,
      won: wonDeals.size,
      lost: lostDeals.size,
      morning: [...row.values()].reduce((n, r) => n + r.morning, 0),
      evening: [...row.values()].reduce((n, r) => n + r.evening, 0)
    },
    stages: [...row.values()],
    operators,
    clients,
    feedback
  };
}

/** Bitta xodimning kun tarixi — vaqt bo'yicha har bir harakati. */
async function timeline(tenantId, { date, userId, now = new Date() } = {}) {
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) throw new ReportError("Xodim noto'g'ri");
  const user = await prisma.user.findFirst({ where: { id: uid, tenantId }, select: { id: true, fullName: true, name: true, email: true } });
  if (!user) throw new ReportError('Xodim topilmadi', 404);
  const day = dayRange(date, now);
  const D = await loadDay(tenantId, day.start, day.until);
  const stageName = new Map(D.stages.map(s => [s.id, s.name]));

  const mine = {
    history: D.dayHistory.filter(h => h.changedById === uid),
    comments: D.comments.filter(c => c.userId === uid),
    calls: D.calls.filter(c => c.managerId === uid),
    tasks: D.tasks.filter(t => t.assignedToId === uid)
  };
  const info = await dealInfo(tenantId, [
    ...mine.history.map(h => h.dealId), ...mine.comments.map(c => c.dealId),
    ...mine.calls.map(c => c.dealId), ...mine.tasks.map(t => t.dealId)
  ]);
  const client = (id) => { const d = info.get(id); return d ? ((d.client && d.client.name) || d.productName || null) : null; };

  const events = [
    ...mine.history.map(h => ({
      kind: 'stage', at: h.changedAt, dealId: h.dealId, client: client(h.dealId),
      text: h.fromStageId ? `${stageName.get(h.fromStageId) || '—'} → ${stageName.get(h.toStageId) || '—'}` : `Yangi lid: ${stageName.get(h.toStageId) || '—'}`
    })),
    ...mine.comments.map(c => ({ kind: 'comment', at: c.createdAt, dealId: c.dealId, client: client(c.dealId), text: clip(c.details, 400) })),
    ...mine.calls.map(c => ({
      kind: 'call', at: c.createdAt, dealId: c.dealId, client: client(c.dealId) || c.clientName || (c.type === 'incoming' ? c.fromNumber : c.toNumber),
      text: `${c.type === 'incoming' ? 'Kiruvchi' : c.type === 'missed' ? "O'tkazib yuborilgan" : 'Chiquvchi'} qo'ng'iroq · ` +
        (answered(c) ? `${Math.floor((c.duration || 0) / 60)}:${pad((c.duration || 0) % 60)}` : 'javob yo\'q') +
        (c.aiSummary ? ` — ${clip(c.aiSummary, 200)}` : '')
    })),
    ...mine.tasks.map(t => ({ kind: 'task', at: t.completedAt, dealId: t.dealId, client: client(t.dealId), text: clip(`${t.title}${t.result ? ' — ' + t.result : ''}`, 300) }))
  ].sort((a, b) => a.at - b.at).slice(0, TIMELINE_LIMIT);

  return { date: day.date, user: { id: user.id, name: userName(user) }, events };
}

module.exports = { build, timeline, dayRange, ReportError };
