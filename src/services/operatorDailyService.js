/**
 * OPERATORLAR BO'YICHA KUNLIK LEADLAR VA SDELKALAR TAHLILI (Tahlil sahifasi).
 * ═══════════════════════════════════════════════════════════════
 * Egasining talabi (2026-12-02): "bugun bo'lingan leadlar bugun, qolib ketgan
 * leadlari ertaga o'tadi, kun bo'yi ishlagan leadlari ishlaydi". Ya'ni xodimning
 * davrdagi lead to'plami = quyidagilarning birlashmasi (bir lead — bir marta):
 *
 *   1. Berilgan  — davrda yaratilgan va shu xodimniki bo'lgan leadlar;
 *   2. Ishlangan — davrda xodim o'zi ishlagan leadlar: izoh, sdelkani tahrirlash,
 *                  o'zi o'zgartirgan bosqich, gaplashilgan qo'ng'iroq;
 *   3. Qoldiq    — avvalgi kunlardan qolgan, davr oxirida hali OCHIQ turgan
 *                  xodimning leadlari (operator bosqichi, Ko'tarmadi, Qayta
 *                  aloqa, 90% zakaz ...). Tegilmagan bo'lsa ham ko'rinadi —
 *                  ertalab "Bugun" 0 bo'lib qolmaydi. Oy yopilib Tarixga o'tgan
 *                  leadlar qoldiqqa kirmaydi.
 *
 * LEAD KIMNIKI: Selo'da lead operatorga uning nomidagi bosqichga o'tkazish
 * bilan beriladi ("кодирхон", "абдумалик"). Shuning uchun egasi — davr
 * oxiridagi bosqich operator bosqichi bo'lsa o'sha operator; bo'lmasa lead
 * davr oxirigacha oxirgi marta qaysi operator bosqichidan o'tgan bo'lsa
 * (operator uni o'z bosqichidan "Ko'tarmadi"ga olgan — baribir uniki);
 * bo'lmasa sdelkaning menejeri (managerId).
 * Rahbar lidni operator bosqichiga o'tkazishi — "taqsimlash", ish emas:
 * rahbarning "ishlangan"iga yozilmaydi.
 *
 * Har bir lead davr oxiridagi bosqichi bo'yicha BITTA ustunga tushadi:
 *   Lead taqsimlandi (new) — "Yangi" / voronkaning birinchi bosqichi /
 *                            operator bosqichi / "taqsim" nomli bosqich;
 *   Jarayonda (progress)   — qolgan ochiq bosqichlar;
 *   Zakaz (won), Otkaz (lost) — FAQAT bosqich bayroqlari (isWon/isLost/
 *                            statusType), nom yoki kind taxmini emas.
 * "Bugun" uchun hozirgi bosqich, o'tgan davr uchun o'sha davr oxiridagi bosqich
 * (DealStageHistory) — kechagi raqamlar bugungi harakatlardan o'zgarmaydi.
 * Zakaz/Otkaz faqat DAVRDA yopilgan (yoki davrda kelgan) leadlar uchun sanaladi.
 *
 * Davr — Toshkent vaqti (UTC+5).
 */
const prisma = require('../config/database');

const TZ_MS = 5 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const ROLE_LABELS = { admin: 'Administrator', manager: 'Menejer', operator: 'Operator' };
// KIM KO'RINADI (egasining talabi, 2026-12-03): jadval — lead bilan ishlaydigan
// xodimlar uchun. Operator roli (0 bo'lsa ham) va o'z nomidagi bosqichi bor xodim
// (roli admin bo'lsa ham — masalan Abdumalik) doim ko'rinadi. Reklamachi/targetolog
// kabi menejerlar faqat davrda leadi bo'lsa; administratorlar (rahbar) ko'rinmaydi.
// Ko'rinmaydigan xodimdagi ochiq leadlar yo'qolib ketmaydi — "operatorga
// biriktirilmagan" bo'lib izohda sanaladi.
const LOG_LIMIT = 300;
const CATS = ['new', 'progress', 'won', 'lost'];
// Ish emas: bosqich o'zgarishi DealStageHistory'dan olinadi (takror sanalmasin),
// lid yaratish — "berildi", tizim yozuvlari — xodim ishi emas
const NOT_WORK_ACTIONS = [
  "Bosqich o'zgartirildi", 'Ommaviy yangilash', 'Sdelka yaratildi',
  'NO_ANSWER', 'NO_ANSWER_RESET', 'DUPLICATE_LEAD'
];

// ── Sana (Toshkent) ────────────────────────────────────────────
const ymdOf = (ms) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const midnightOf = (ymd) => new Date(Date.parse(ymd + 'T00:00:00Z') - TZ_MS);
const addDays = (ymd, n) => ymdOf(midnightOf(ymd).getTime() + n * DAY_MS + 12 * 3600 * 1000);
function validYmd(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? m[0] : null;
}

/** filter: today | yesterday | week (7 kun) | month | range (startDate, endDate — YYYY-MM-DD) */
function resolveRange({ filter = 'today', startDate, endDate } = {}, now = new Date()) {
  const today = ymdOf(now.getTime());
  let from = today, to = today;
  if (filter === 'yesterday') from = to = addDays(today, -1);
  else if (filter === 'week') from = addDays(today, -6);
  else if (filter === 'month') from = today.slice(0, 8) + '01';
  else if (filter === 'range') {
    const a = validYmd(startDate), b = validYmd(endDate);
    if (a && b) { from = a; to = b; }
    if (from > to) [from, to] = [to, from];
    // Juda uzun davr bazani bo'g'masin — 1 yil
    if (Date.parse(to) - Date.parse(from) > 366 * DAY_MS) from = addDays(to, -366);
  } else filter = 'today';
  return { filter, start: midnightOf(from), end: midnightOf(addDays(to, 1)), startKey: from, endKey: to };
}

// ── Operator bosqichi: bosqich nomi = xodim ismi ────────────────
// Kirill/lotin, q/k, x/h, o'/o farqlari bir xil deb olinadi: "кодирхон" = "Qodirxon".
const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh',
  ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', қ: 'k', ғ: 'g', ў: 'o', ҳ: 'h'
};
function normName(s) {
  return String(s || '').normalize('NFKC').toLowerCase().trim()
    .replace(/[а-яёқғўҳ]/g, ch => CYR[ch] != null ? CYR[ch] : ch)
    .replace(/[`'ʻʼ‘’]/g, '')
    .replace(/q/g, 'k').replace(/x/g, 'h')
    .replace(/[^a-z0-9]/g, '');
}
const userName = (u) => u.fullName || u.name || u.email || 'Nomsiz';

/**
 * stageId → userId: operator bosqichlari (bosqich nomi = xodim ismi).
 * Mos kelish darajasi: to'liq ism (3) > ism (2) > bosqich nomidagi so'z ismga
 * teng, masalan "Abdumalik leadlari" (1). Bir darajada bir nechta xodim chiqsa:
 * operator roli, keyin shu bosqichdan eng ko'p lid olib ishlagan xodim
 * (moves: stageId → Map(userId → soni)); baribir teng bo'lsa — hech kimniki emas.
 * Tizim bosqichlari (Ko'tarmadi, Qayta aloqa...) va zakaz/otkaz — operator bosqichi emas.
 */
function mapOperatorStages(stages, users, moves = new Map()) {
  const people = users.filter(u => u.isActive !== false).map(u => {
    const full = userName(u);
    return { u, full: normName(full), first: normName(String(full).trim().split(/\s+/)[0]) };
  });
  const out = new Map();
  for (const s of stages) {
    // kind 'new' ruxsat: "Abdumalik leadlari" kabi nom eski taxmindan 'new' olgan bo'lishi mumkin
    if ((s.kind && s.kind !== 'new') || s.isWon || s.isLost || s.statusType === 'won' || s.statusType === 'lost') continue;
    const whole = normName(s.name);
    const tokens = String(s.name || '').split(/[\s,.;:()\-_/|]+/).map(normName).filter(t => t.length >= 4);
    let best = 0, cands = [];
    for (const p of people) {
      let score = 0;
      if (p.full.length >= 3 && whole === p.full) score = 3;
      else if (p.first.length >= 3 && whole === p.first) score = 2;
      else if (p.first.length >= 4 && (tokens.includes(p.first) || tokens.includes(p.full))) score = 1;
      if (!score) continue;
      if (score > best) { best = score; cands = [p.u]; } else if (score === best) cands.push(p.u);
    }
    if (cands.length > 1) {
      const ops = cands.filter(u => u.role === 'operator');
      if (ops.length) cands = ops;
    }
    if (cands.length > 1) {
      const m = moves.get(s.id) || new Map();
      const top = Math.max(...cands.map(u => m.get(u.id) || 0));
      const leaders = cands.filter(u => (m.get(u.id) || 0) === top);
      cands = top > 0 && leaders.length === 1 ? leaders : [];
    }
    if (cands.length === 1) out.set(s.id, cands[0].id);
  }
  return out;
}

const isWonStage = (s) => !!s && (s.isWon || s.statusType === 'won');
const isLostStage = (s) => !!s && (s.isLost || s.statusType === 'lost');

/** Sof funksiya: lead toifasi. status — sdelkaning o'z holati (faqat joriy davr uchun). */
function categoryOf(stage, { status = null, isNewStage = false } = {}) {
  if (status === 'lost' || isLostStage(stage)) return 'lost';
  if (status === 'won' || isWonStage(stage)) return 'won';
  if (!stage || isNewStage) return 'new';
  return 'progress';
}

/**
 * Sof funksiya: o'tgan davr uchun sdelkaning davr oxiridagi bosqichi.
 * before — davr oxirigacha oxirgi o'tish; after — davrdan keyingi birinchi o'tish.
 */
function stageAtEnd(currentStageId, before, after) {
  if (before) return before.toStageId;
  if (after && after.fromStageId) return after.fromStageId;
  return currentStageId;
}

async function computeOperatorDaily(tenantId, query = {}, { now = new Date() } = {}) {
  const period = resolveRange(query, now);
  const range = { gte: period.start, lt: period.end };
  const isPast = period.end.getTime() <= now.getTime();

  const [stages, users, closedPeriods] = await Promise.all([
    prisma.pipelineStage.findMany({
      where: { tenantId },
      select: { id: true, name: true, color: true, order: true, kind: true, isWon: true, isLost: true, statusType: true, pipelineId: true }
    }),
    prisma.user.findMany({ where: { tenantId }, select: { id: true, fullName: true, name: true, email: true, role: true, isActive: true, avatar: true } }),
    isPast ? prisma.closedPeriod.findMany({ where: { tenantId, closedAt: { gte: period.end } }, select: { id: true } }).catch(() => []) : []
  ]);
  const stageById = new Map(stages.map(s => [s.id, s]));
  const userById = new Map(users.map(u => [u.id, u]));
  // Bir xil ismli xodimlar bo'lsa — kim shu bosqichdan lid olib ishlagan (90 kun)
  const custom = stages.filter(s2 => !s2.kind || s2.kind === 'new').map(s2 => s2.id);
  const moveRows = custom.length && users.length > 1
    ? await prisma.dealStageHistory.groupBy({
        by: ['fromStageId', 'changedById'],
        where: { tenantId, fromStageId: { in: custom }, changedById: { not: null }, changedAt: { gte: new Date(now.getTime() - 90 * DAY_MS) } },
        _count: { _all: true }
      }).catch(() => [])
    : [];
  const moves = new Map();
  moveRows.forEach(r => { if (!moves.has(r.fromStageId)) moves.set(r.fromStageId, new Map()); moves.get(r.fromStageId).set(r.changedById, r._count._all); });
  const opStage = mapOperatorStages(stages, users, moves);
  const opOwners = new Set(opStage.values());
  // Voronkaning birinchi bosqichi — "Yangi"
  const firstOf = new Map();
  for (const s of stages) {
    const k = s.pipelineId || 0;
    const f = firstOf.get(k);
    if (!f || (s.order || 0) < (f.order || 0) || ((s.order || 0) === (f.order || 0) && s.id < f.id)) firstOf.set(k, s);
  }
  const isNewStage = (s) => !!s && (s.kind === 'new' || opStage.has(s.id) || /taqsim/i.test(s.name || '') || (firstOf.get(s.pipelineId || 0) || {}).id === s.id);
  const isOpen = (s) => !!s && !isWonStage(s) && !isLostStage(s);
  const openStageIds = stages.filter(isOpen).map(s => s.id);

  // Qoldiq nomzodlari: davr boshigacha kelgan, davr oxirida doskada (Tarixga
  // o'tmagan) bo'lgan; hozir ochiq bosqichda yoki davrdan keyin bosqichi o'zgargan.
  const boardAtEnd = isPast
    ? { OR: [{ closedPeriodId: null }, ...(closedPeriods.length ? [{ closedPeriodId: { in: closedPeriods.map(p => p.id) } }] : [])] }
    : { closedPeriodId: null };
  const carryWhere = {
    tenantId,
    createdAt: { lt: period.start },
    AND: [
      boardAtEnd,
      { OR: [{ managerId: { not: null } }, { stageId: { in: [...opStage.keys()].length ? [...opStage.keys()] : [-1] } }] },
      {
        OR: [
          { stageId: { in: openStageIds.length ? openStageIds : [-1] }, status: { notIn: ['won', 'lost'] } },
          ...(isPast ? [{ stageHistory: { some: { changedAt: { gte: period.end } } } }] : [])
        ]
      }
    ]
  };

  const [logs, history, calls, created, carry] = await Promise.all([
    prisma.activityLog.findMany({
      where: { tenantId, dealId: { not: null }, userId: { not: null }, createdAt: range, action: { notIn: NOT_WORK_ACTIONS } },
      select: { dealId: true, userId: true, createdAt: true, action: true }
    }),
    // Avtomatika (changedById = null) o'tishlari ham kerak: "davrda yopilgan" va egasi uchun
    prisma.dealStageHistory.findMany({
      where: { tenantId, changedAt: range },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
      select: { dealId: true, changedById: true, changedAt: true, fromStageId: true, toStageId: true }
    }),
    prisma.callLog.findMany({
      where: { tenantId, dealId: { not: null }, managerId: { not: null }, duration: { gt: 0 }, OR: [{ answeredAt: range }, { startedAt: range }, { createdAt: range }] },
      select: { dealId: true, managerId: true, answeredAt: true, startedAt: true, createdAt: true }
    }),
    prisma.deal.findMany({ where: { tenantId, createdAt: range, ...prisma.ALL_PERIODS }, select: { id: true } }),
    prisma.deal.findMany({ where: carryWhere, select: { id: true } })
  ]);

  // Xodim → leadlar: dealId → { at: oxirgi ish vaqti, move, assigned, carried }
  const staff = new Map();
  const leadsOf = (userId) => { if (!staff.has(userId)) staff.set(userId, new Map()); return staff.get(userId); };
  const touch = (userId, dealId, at, move) => {
    if (!userById.has(userId)) return;
    const m = leadsOf(userId);
    const cur = m.get(dealId);
    if (!cur) { m.set(dealId, { at, move: move || null }); return; }
    if (!cur.at || at > cur.at) { cur.at = at; if (move) cur.move = move; }
    else if (move && !cur.move) cur.move = move;
  };
  logs.forEach(l => { if (!/^Selo AI/i.test(l.action || '')) touch(l.userId, l.dealId, l.createdAt); });
  calls.forEach(c => touch(c.managerId, c.dealId, c.answeredAt || c.startedAt || c.createdAt));
  history.forEach(h => {
    if (!h.changedById) return;
    // Lidni operator bosqichiga boshqa xodim o'tkazdi — bu taqsimlash, ish emas
    const target = opStage.get(h.toStageId);
    if (target && target !== h.changedById) return;
    touch(h.changedById, h.dealId, h.changedAt, { from: h.fromStageId, to: h.toStageId });
  });

  const closedInPeriod = new Set(created.map(d => d.id));
  history.forEach(h => { const s = stageById.get(h.toStageId); if (isWonStage(s) || isLostStage(s)) closedInPeriod.add(h.dealId); });

  const allIds = new Set([...created.map(d => d.id), ...carry.map(d => d.id)]);
  staff.forEach(m => m.forEach((_, id) => allIds.add(id)));
  const deals = allIds.size
    ? await prisma.deal.findMany({
        where: { tenantId, id: { in: [...allIds] }, ...prisma.ALL_PERIODS },
        select: {
          id: true, productName: true, title: true, amount: true, currency: true, stageId: true, status: true, createdAt: true, managerId: true,
          client: { select: { name: true, phone: true } },
          contact: { select: { firstName: true, lastName: true, phone: true } }
        }
      })
    : [];

  // O'tgan davr: har bir sdelkaning davr oxiridagi bosqichi (2 ta batch so'rov)
  const endStage = new Map();
  if (isPast && deals.length) {
    const ids = deals.map(d => d.id);
    const [before, after] = await Promise.all([
      prisma.dealStageHistory.findMany({
        where: { tenantId, dealId: { in: ids }, changedAt: { lt: period.end } },
        orderBy: [{ dealId: 'asc' }, { changedAt: 'desc' }, { id: 'desc' }],
        distinct: ['dealId'],
        select: { dealId: true, toStageId: true }
      }),
      prisma.dealStageHistory.findMany({
        where: { tenantId, dealId: { in: ids }, changedAt: { gte: period.end } },
        orderBy: [{ dealId: 'asc' }, { changedAt: 'asc' }, { id: 'asc' }],
        distinct: ['dealId'],
        select: { dealId: true, fromStageId: true }
      })
    ]);
    const b = new Map(before.map(h => [h.dealId, h]));
    const a = new Map(after.map(h => [h.dealId, h]));
    deals.forEach(d => endStage.set(d.id, stageAtEnd(d.stageId, b.get(d.id), a.get(d.id))));
  }

  // Har bir leadning davr oxirigacha oxirgi operator bosqichi (kirgan yoki chiqqan) — egasi uchun
  const opIds = [...opStage.keys()];
  const lastOpOwner = new Map();
  if (opIds.length && deals.length) {
    const rows = await prisma.dealStageHistory.findMany({
      where: { tenantId, dealId: { in: deals.map(d => d.id) }, changedAt: { lt: period.end }, OR: [{ toStageId: { in: opIds } }, { fromStageId: { in: opIds } }] },
      orderBy: [{ dealId: 'asc' }, { changedAt: 'desc' }, { id: 'desc' }],
      distinct: ['dealId'],
      select: { dealId: true, fromStageId: true, toStageId: true }
    });
    rows.forEach(h => lastOpOwner.set(h.dealId, opStage.get(h.toStageId) || opStage.get(h.fromStageId)));
  }

  const createdSet = new Set(created.map(d => d.id));
  const carrySet = new Set(carry.map(d => d.id));
  const info = new Map(); // dealId → { deal, stageId, cat }
  for (const d of deals) {
    const stageId = isPast ? endStage.get(d.id) : d.stageId;
    const st = stageById.get(stageId) || null;
    // O'tgan davrda sdelkaning hozirgi status'i keyin o'zgargan bo'lishi mumkin — faqat bosqichga qaraymiz
    const cat = categoryOf(st, { status: isPast ? null : d.status, isNewStage: isNewStage(st) });
    info.set(d.id, { deal: d, stageId, cat });
    // Egasi: operator bosqichi → oxirgi o'tgan operator bosqichi → menejer
    const owner = opStage.get(stageId) || lastOpOwner.get(d.id) || d.managerId;
    if (!owner || !userById.has(owner)) continue;
    if (createdSet.has(d.id)) {
      const m = leadsOf(owner);
      if (!m.has(d.id)) m.set(d.id, { at: null, move: null });
      m.get(d.id).assigned = true;
    } else if (carrySet.has(d.id) && isOpen(st)) {
      const m = leadsOf(owner);
      if (!m.has(d.id)) m.set(d.id, { at: null, move: null, carried: true });
    }
  }

  const stageName = (id) => (stageById.get(id) || {}).name || null;
  const stageRank = new Map(
    [...stages].sort((x, y) => (x.pipelineId || 0) - (y.pipelineId || 0) || (x.order || 0) - (y.order || 0) || x.id - y.id).map((s, i) => [s.id, i])
  );

  const operators = [];
  const hiddenOpen = new Set();
  for (const u of users) {
    const leads = staff.get(u.id);
    const cat = { new: 0, progress: 0, won: 0, lost: 0 };
    const progress = new Map();
    const wonByCurrency = {};
    const rows = [];
    let touched = 0, assignedCount = 0, carried = 0;
    for (const [id, w] of leads || []) {
      const x = info.get(id);
      if (!x) continue; // o'chirilgan sdelka
      // Oldin yopilgan sdelka (bugun faqat izoh yozilgan) — bugungi Zakaz/Otkaz emas
      if ((x.cat === 'won' || x.cat === 'lost') && !closedInPeriod.has(id)) continue;
      cat[x.cat]++;
      if (w.at) touched++;
      if (w.assigned) assignedCount++;
      if (w.carried && !w.at && !w.assigned) carried++;
      if (x.cat === 'progress') {
        const key = x.stageId || 0;
        const st = stageById.get(x.stageId);
        const p = progress.get(key) || { stageId: key, name: stageName(x.stageId) || 'Bosqichsiz', color: (st && st.color) || null, count: 0, order: stageRank.has(key) ? stageRank.get(key) : 1e9 };
        p.count++;
        progress.set(key, p);
      } else if (x.cat === 'won') {
        const cur = String(x.deal.currency || 'UZS').toUpperCase();
        wonByCurrency[cur] = (wonByCurrency[cur] || 0) + Number(x.deal.amount || 0);
      }
      const d = x.deal;
      const contactName = d.contact ? [d.contact.firstName, d.contact.lastName].filter(Boolean).join(' ') : '';
      rows.push({
        dealId: id,
        title: d.productName || d.title || `Sdelka #${id}`,
        clientName: (d.client && d.client.name) || contactName || "Noma'lum mijoz",
        clientPhone: (d.client && d.client.phone) || (d.contact && d.contact.phone) || '—',
        fromStage: w.move ? (stageName(w.move.from) || 'Bosqichsiz') : null,
        toStage: w.move ? stageName(w.move.to) : null,
        currentStage: stageName(x.stageId) || '—',
        category: x.cat,
        kind: w.at ? 'worked' : w.assigned ? 'assigned' : 'carried',
        amount: Number(d.amount || 0),
        currency: d.currency || 'UZS',
        timestamp: w.at || (w.assigned ? d.createdAt : null) || null
      });
    }
    const total = CATS.reduce((t, k) => t + cat[k], 0);
    const ownsStage = opOwners.has(u.id);
    const listed = ownsStage || (u.isActive !== false && u.role === 'operator') || (u.role !== 'admin' && total > 0);
    if (!listed) {
      // Rahbar / lead bilan ishlamaydigan xodim — jadvalda yo'q, ochiq leadlari "biriktirilmagan"
      for (const row of rows) if (row.category === 'new' || row.category === 'progress') hiddenOpen.add(row.dealId);
      continue;
    }
    const catOrder = { won: 0, lost: 1, progress: 2, new: 3 };
    rows.sort((a, b) =>
      (b.timestamp ? new Date(b.timestamp).getTime() : 0) - (a.timestamp ? new Date(a.timestamp).getTime() : 0) ||
      catOrder[a.category] - catOrder[b.category] || b.dealId - a.dealId);
    operators.push({
      id: u.id,
      name: userName(u),
      role: ownsStage ? 'Operator' : (ROLE_LABELS[u.role] || u.role),
      isAdmin: u.role === 'admin' && !ownsStage,
      avatar: u.avatar || null,
      isActive: u.isActive !== false,
      total,
      cat,
      progressBy: [...progress.values()].sort((a, b) => a.order - b.order || b.count - a.count),
      wonByCurrency,
      touched,
      assigned: assignedCount,
      carried,
      leadLogs: rows.slice(0, LOG_LIMIT),
      leadLogsTruncated: rows.length > LOG_LIMIT
    });
  }
  // Administrator ko'rinadi, lekin asosiy emas — operatorlardan keyin
  operators.sort((a, b) => (a.isAdmin - b.isAdmin) || (b.total - a.total) || (b.cat.won - a.cat.won) || a.name.localeCompare(b.name));

  const cat = { new: 0, progress: 0, won: 0, lost: 0 };
  const progMap = new Map();
  const wonByCurrency = {};
  operators.forEach(o => {
    CATS.forEach(k => { cat[k] += o.cat[k]; });
    o.progressBy.forEach(p => { const m = progMap.get(p.stageId); if (m) m.count += p.count; else progMap.set(p.stageId, { ...p }); });
    Object.entries(o.wonByCurrency).forEach(([k, v]) => { wonByCurrency[k] = (wonByCurrency[k] || 0) + v; });
  });
  const total = cat.new + cat.progress + cat.won + cat.lost;
  return {
    filter: period.filter,
    startDate: period.startKey,
    endDate: period.endKey,
    isPast,
    totals: {
      total,
      cat,
      progressBy: [...progMap.values()].sort((a, b) => a.order - b.order || b.count - a.count),
      wonByCurrency,
      newLeads: created.length,
      // Jadvaldagi xodimlarning hech birida yo'q, rahbar nomidagi ochiq leadlar
      unassigned: [...hiddenOpen].filter(id => !operators.some(o => o.leadLogs.some(l => l.dealId === id))).length,
      activeUsers: operators.filter(o => o.touched > 0).length,
      lostPct: total ? Math.round((cat.lost / total) * 100) : null
    },
    operators
  };
}

module.exports = { computeOperatorDaily, resolveRange, categoryOf, stageAtEnd, normName, mapOperatorStages };
