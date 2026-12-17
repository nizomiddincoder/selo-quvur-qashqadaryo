/**
 * OY YOPISH — "TARIX"
 * ═══════════════════════════════════════════════════════════════
 * Har oyning 1-kuni o'tgan oy avtomatik yopiladi (runAutoClose); admin
 * istalgan payt qo'lda ham yopishi mumkin:
 *
 *   • ISHLANGAN sdelkalar (yutilgan, yo'qotilgan) tarixga o'tadi;
 *   • ishlanmaganlari (natijasi yo'q, jarayondagi) voronkada qoladi va
 *     natija chiqqan oyning hisobotiga kiradi. Lead faqat KELGAN oyida
 *     sanaladi — oylar yig'indisi haqiqiy lead sonini beradi;
 *   • xarajatlar tarixga o'tadi;
 *   • BAJARILGAN vazifalar tarixga o'tadi, bajarilmaganlari yangi oyga
 *     ko'chadi (ish yo'qolmasin). Trello kartochkalariga tegilmaydi —
 *     ular oylik emas, loyiha doskasi;
 *   • mijozlar, kontaktlar, yozishmalar, qo'ng'iroqlar joyida qoladi.
 *
 * Hech narsa O'CHIRILMAYDI: yozuvlarga closedPeriodId qo'yiladi va ular
 * kundalik ro'yxatlardan yashiriladi (src/config/database.js → "ochiq davr"
 * filtri). Shu sababli yopilgan oyni qayta ochish (reopen) va bitta
 * sdelkani voronkaga qaytarish (restoreDeal) mumkin.
 *
 * Yopilgan paytdagi yakuniy hisobot ClosedPeriod.summary'da MUZLATILADI:
 * keyin oylik, KPI stavkasi yoki bosqich nomi o'zgarsa ham o'sha oyning
 * raqamlari o'zgarmaydi. Formulalar Tahlil paneli va Oylik & KPI sahifasi
 * bilan bir xil (routes/dashboard.js) — raqamlar sahifalar orasida mos.
 */
const prisma = require('../config/database');
const kpiConfig = require('../config/kpiConfig');
const { isWonDeal, isLostDeal } = require('../utils/dealStatus');
const dealTariffs = require('../config/dealTariffs');
const currency = require('./currency');
const edition = require('../config/edition');
const { deliveryPipelineIdSet } = require('../utils/deliveryPipelines');

const OYLAR = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
// 2 — natija bosqichdan aniqlanadi (1-versiyada eskirgan deal.status ham hisobga
// olinib, voronkadagi tirik lid tarixga ketib qolardi; repairAutoPeriods)
const SUMMARY_VERSION = 2;
const CHUNK = 2000;

class PeriodError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; this.expose = true; }
}

const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthTitle = (d) => `${d.getFullYear()}-yil ${OYLAR[d.getMonth()]}`;
const sum = (rows, fn) => rows.reduce((s, r) => s + (Number(fn(r)) || 0), 0);
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Sdelka natijasi — BOSQICHIDAN (voronkada qaysi ustunda tursa). deal.status
 * eskirib qolishi mumkin: "Otkaz"dan "Qayta aloqa"ga qaytarilgan yoki ommaviy
 * "otkaz" bosqichsiz belgilangan sdelka ekranda ochiq ustunda turadi, lekin
 * statusi 'lost'. Statusga faqat bosqichi yo'q sdelkada qaraladi.
 */
function outcomeOf(deal) {
  const st = deal.stage;
  if (st) {
    // Faqat bosqich sozlamasidagi belgi. `kind`ga qaralmaydi: eski bazalarda
    // u bosqich NOMIDAN taxmin qilingan ("90% Zakaz" → won) — shunda hali
    // yopilmagan 90% lidlar "zakaz" bo'lib tarixga ketib qolardi.
    if (st.isWon || st.statusType === 'won') return 'won';
    if (st.isLost || st.statusType === 'lost') return 'lost';
    return 'open';
  }
  if (isWonDeal(deal)) return 'won';
  if (isLostDeal(deal)) return 'lost';
  return 'open';
}

/**
 * Yopish sanasi (shu KUN oxirigacha yaratilgan yozuvlar yopiladi).
 * Berilmasa: oyning dastlabki 7 kunida — o'tgan oyning oxirgi kuni
 * (hisob-kitob odatda yangi oy boshida qilinadi; yangi oyning dastlabki
 * leadlari eski oyga qo'shilib ketmasin), aks holda — hozir.
 */
function resolveEndDate(input, now = new Date()) {
  if (input) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(input).trim());
    if (!m) throw new PeriodError("Sana formati noto'g'ri (YYYY-MM-DD)");
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
    if (isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1) throw new PeriodError("Sana noto'g'ri");
    if (d.getTime() - now.getTime() > 24 * 3600 * 1000) throw new PeriodError("Kelajak sanasi bilan oyni yopib bo'lmaydi");
    return d > now ? now : d;
  }
  if (now.getDate() <= 7) return new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
  return now;
}

/** Yetkazib berish ("zakaz") voronkalari — sotuv hisobotidan alohida; qoida
 *  bitta joyda (src/utils/deliveryPipelines.js, Pipeline.kind bo'yicha), Tahlil va
 *  Diagnostika bilan bir xil. `db` — tranzaksiya ichida (repairAutoPeriods) ham ishlaydi. */
const deliveryPipelineIds = (tenantId, db = prisma) => deliveryPipelineIdSet(db, tenantId);

/**
 * Ochiq davr yozuvlarini yig'ib, yakuniy hisobotni hisoblaydi. Bazaga
 * HECH NARSA yozmaydi — "Oyni yopish" oynasidagi oldindan ko'rish ham,
 * yopishning o'zi ham shu funksiyadan foydalanadi (ko'rsatilgan raqam =
 * saqlangan raqam).
 */
async function collect(tenantId, endDate, { historical = false, salarySnapshot = null, only = null } = {}, db = prisma) {
  const lastPeriod = await db.closedPeriod.findFirst({ where: { tenantId }, orderBy: { endDate: 'desc' }, select: { endDate: true } });
  const lastEnd = lastPeriod ? lastPeriod.endDate : null;
  // Oldingi hisobotda sanalmagan lead — shu davrda kelgan
  const isNewLead = (d) => !lastEnd || new Date(d.createdAt) > lastEnd;

  const openUntil = { tenantId, closedPeriodId: null, createdAt: { lte: endDate } };

  const [rawDeals, rawExpenses, tasks, users, salaries, settings, dlvIds] = await Promise.all([
    db.deal.findMany({
      where: openUntil,
      select: {
        id: true, amount: true, paidAmount: true, costPrice: true, currency: true, status: true, source: true, tariff: true,
        managerId: true, stageId: true, pipelineId: true, createdAt: true, productName: true,
        stage: { select: { id: true, name: true, color: true, order: true, isWon: true, isLost: true, statusType: true, kind: true, pipelineId: true } },
        pipeline: { select: { id: true, name: true } }
      }
    }),
    // Xarajat — XARAJAT SANASI (`date`) bo'yicha, Tahlil va Excel bilan bir
    // xil (ilgari createdAt edi: 30-sentabr xarajati 2-oktabrda kiritilsa
    // oktabr oyiga tushardi).
    db.expense.findMany({ where: { tenantId, closedPeriodId: null, date: { lte: endDate } }, select: { id: true, amount: true, category: true, date: true, createdAt: true } }),
    db.task.findMany({
      where: { ...openUntil, boardId: null },
      select: { id: true, completed: true, status: true, dueDate: true, assignedToId: true, createdAt: true }
    }),
    db.user.findMany({ where: { tenantId }, select: { id: true, fullName: true, name: true, email: true, role: true, isActive: true }, orderBy: { id: 'asc' } }),
    // O'tgan oylar birinchi marta yopilganda o'sha oyning oyligi noma'lum
    historical || salarySnapshot ? [] : db.managerSalary.findMany({ where: { tenantId } }),
    db.companySettings.findFirst({ where: { tenantId }, select: { kpiConfig: true } }).catch(() => null),
    deliveryPipelineIds(tenantId, db)
  ]);

  // Valyuta: savdo va xarajatlar ASOSIY valyutaga (har biri o'z sanasidagi
  // Markaziy bank kursi bilan). Oylik/KPI/jarima — so'mda qoladi.
  const fx = await currency.context(tenantId);
  const deals = fx.normalizeDeals(rawDeals);
  const expenses = fx.normalizeExpenses(rawExpenses);

  const month = monthKey(endDate);
  const fines = historical || salarySnapshot ? [] : await db.managerFine.findMany({ where: { tenantId, month } });
  const cfg = kpiConfig.oqi(settings && settings.kpiConfig);

  // ── Savdo ──
  const tagged = deals.map(d => ({ ...d, outcome: outcomeOf(d), isNew: isNewLead(d), isDelivery: dlvIds.has(d.stage?.pipelineId ?? d.pipelineId) }));
  const sales = tagged.filter(d => !d.isDelivery);
  const won = sales.filter(d => d.outcome === 'won');
  const lost = sales.filter(d => d.outcome === 'lost');
  const open = sales.filter(d => d.outcome === 'open');
  const revenue = sum(won, d => d.amount);
  const paid = sum(won, d => d.paidAmount);
  const cost = sum(won, d => d.costPrice);

  // ── Bosqichlar va manbalar kesimi ──
  const stageMap = new Map();
  for (const d of sales) {
    const key = d.stage ? d.stage.id : 0;
    const row = stageMap.get(key) || {
      name: d.stage ? d.stage.name : 'Bosqich biriktirilmagan', color: (d.stage && d.stage.color) || '#94A3B8',
      order: d.stage ? d.stage.order : 9999, pipeline: d.pipeline ? d.pipeline.name : null, outcome: d.outcome, count: 0, amount: 0
    };
    row.count += 1; row.amount += d.amount || 0;
    stageMap.set(key, row);
  }
  const sourceMap = new Map();
  for (const d of sales) {
    const key = (d.source || 'oddiy').toLowerCase();
    const row = sourceMap.get(key) || { source: key, leads: 0, total: 0, won: 0, wonAmount: 0 };
    row.total += 1;
    if (d.isNew) row.leads += 1;
    if (d.outcome === 'won') { row.won += 1; row.wonAmount += d.amount || 0; }
    sourceMap.set(key, row);
  }

  // ── Tariflar kesimi (Selo 1/2/3, Individual; faqat 'tariffs' moduli bor tarifda) ──
  const tariffRows = [];
  if (edition.hasModule('tariffs')) {
    const groups = [...dealTariffs.TARIFFS.map(t => ({ key: t.key, label: t.label })), { key: null, label: 'Tanlanmagan' }];
    for (const g of groups) {
      const mine = sales.filter(d => (dealTariffs.isTariff(d.tariff) ? d.tariff : null) === g.key);
      if (!mine.length) continue;
      const w = mine.filter(d => d.outcome === 'won');
      tariffRows.push({
        tariff: g.key, label: g.label, leads: mine.filter(d => d.isNew).length, won: w.length,
        wonAmount: round(sum(w, d => d.amount)), paid: round(sum(w, d => d.paidAmount)),
        conversion: Math.round((w.length / mine.length) * 100)
      });
    }
  }

  // ── Menejerlar: natija + oylik (Oylik & KPI sahifasi formulasi) ──
  const managers = users.map(u => {
    const mine = sales.filter(d => d.managerId === u.id);
    const isAdmin = u.role === 'admin';
    const wonMine = isAdmin ? [] : mine.filter(d => d.outcome === 'won');
    // Qayta hisoblashda (repairAutoPeriods) oylik o'sha oy yopilgan paytdagi
    // holatidan olinadi — keyin kiritilgan yangi oy avansi aralashmasin
    const snap = salarySnapshot ? salarySnapshot.get(u.id) : null;
    const sal = salarySnapshot ? (snap && snap.sal) : salaries.find(s => s.managerId === u.id);
    const myFines = salarySnapshot ? [{ amount: snap ? snap.totalFines : 0 }] : fines.filter(f => f.managerId === u.id);
    const baseSalary = (sal && sal.baseSalary) || 0;
    const advance = (sal && sal.advance) || 0;
    const bonus = (sal && sal.bonus) || 0;
    const savedKpi = (sal && sal.kpiBonus) || 0;
    // Qo'lda kiritilgan KPI bo'lsa — o'sha; aks holda yutilgan sdelka × stavka
    const kpiBonus = historical ? 0 : (savedKpi > 0 ? savedKpi : (isAdmin ? 0 : wonMine.length * cfg.perDeal));
    const totalFines = sum(myFines, f => f.amount);
    const myTasks = tasks.filter(t => t.assignedToId === u.id);
    return {
      id: u.id,
      name: u.fullName || u.name || u.email || 'Xodim',
      role: u.role,
      isActive: u.isActive !== false,
      leads: mine.filter(d => d.isNew).length,
      wonCount: wonMine.length,
      wonAmount: round(sum(wonMine, d => d.amount)),
      lostCount: mine.filter(d => d.outcome === 'lost').length,
      openCount: mine.filter(d => d.outcome === 'open').length,
      conversion: mine.length ? Math.round((wonMine.length / mine.length) * 100) : 0,
      tasksDone: myTasks.filter(t => t.completed).length,
      tasksOpen: myTasks.filter(t => !t.completed).length,
      baseSalary, kpiBonus, bonus, advance, totalFines: round(totalFines),
      // Qoldiq (qo'lga) = Oylik + KPI + Bonus − Avans − Jarima
      payout: round(baseSalary + kpiBonus + bonus - totalFines - advance),
      // Qayta ochishda oylik kartochkasini aynan tiklash uchun xom qiymatlar
      _saved: sal ? { advance, bonus, kpiBonus: savedKpi } : null
    };
  }).filter(m => m.leads || m.wonCount || m.lostCount || m.openCount || m.baseSalary || m.kpiBonus || m.bonus || m.advance || m.totalFines || m.tasksDone || m.tasksOpen || (m.isActive && m.role !== 'admin'));

  // ── Xarajatlar ──
  const expenseByCategory = {};
  for (const e of expenses) {
    const c = e.category || 'other';
    expenseByCategory[c] = round((expenseByCategory[c] || 0) + (e.amount || 0));
  }
  const expensesTotal = sum(expenses, e => e.amount);
  // Hisoblangan ish haqi fondi (avans ayirilmagan: avans — to'langan qism, xarajat emas)
  const payroll = sum(managers, m => Math.max(m.baseSalary + m.kpiBonus + m.bonus - m.totalFines, 0));

  // ── Vazifalar ──
  const doneTasks = tasks.filter(t => t.completed);
  const openTasks = tasks.filter(t => !t.completed);

  // Voronkada qolgan eski lid davr boshini orqaga surmasin
  const allDates = [...deals, ...expenses, ...tasks].map(r => r.createdAt).filter(Boolean).map(d => new Date(d).getTime());
  const startDate = lastEnd ? new Date(lastEnd.getTime() + 1) : (allDates.length ? new Date(Math.min(...allDates)) : null);
  const newClients = await db.client.count({
    where: { tenantId, createdAt: { lte: endDate, ...(startDate ? { gte: startDate } : {}) } }
  }).catch(() => 0);

  const summary = {
    version: SUMMARY_VERSION,
    month,
    kpiPerDeal: cfg.perDeal,
    labels: cfg.labels,
    payrollSkipped: !!historical,
    sales: {
      leads: sales.filter(d => d.isNew).length,   // shu davrda KELGAN leadlar
      handled: won.length + lost.length,          // ishlangan (natija chiqqan)
      carried: open.length,                       // voronkada qolgan
      wonCount: won.length, wonAmount: round(revenue),
      lostCount: lost.length, lostAmount: round(sum(lost, d => d.amount)),
      openCount: open.length, openAmount: round(sum(open, d => d.amount)),
      paid: round(paid), debt: round(Math.max(revenue - paid, 0)),
      cost: round(cost), grossProfit: round(revenue - cost),
      conversion: sales.length ? Math.round((won.length / sales.length) * 100) : 0,
      avgCheck: won.length ? round(revenue / won.length) : 0,
      deliveryCount: tagged.length - sales.length
    },
    stages: [...stageMap.values()].sort((a, b) => a.order - b.order).map(({ order, ...r }) => ({ ...r, amount: round(r.amount) })),
    tariffs: tariffRows,
    sources: [...sourceMap.values()].sort((a, b) => b.leads - a.leads).map(({ total, ...r }) => ({ ...r, wonAmount: round(r.wonAmount), conversion: total ? Math.round((r.won / total) * 100) : 0 })),
    managers,
    expenses: { count: expenses.length, total: round(expensesTotal), byCategory: expenseByCategory },
    payroll: {
      accrued: round(payroll),
      advance: round(sum(managers, m => m.advance)),
      fines: round(sum(managers, m => m.totalFines)),
      payout: round(sum(managers, m => m.payout))
    },
    tasks: {
      done: doneTasks.length, carried: openTasks.length,
      overdue: openTasks.filter(t => t.dueDate && new Date(t.dueDate) < endDate).length
    },
    newClients,
    // Sof foyda = Tushum − Tan narx − Xarajatlar (Tahlil paneli formulasi);
    // ish haqi alohida ko'rsatiladi va "ish haqidan keyin" qatori ham beriladi.
    netProfit: round(revenue - cost - expensesTotal),
    // Ish haqi so'mda hisoblanadi — "ish haqidan keyin" uchun asosiy valyutaga
    netAfterPayroll: round(revenue - cost - expensesTotal - fx.fromSom(payroll, endDate)),
    // Pul summalari shu valyutada; payroll/managers maosh maydonlari — so'mda
    currency: fx.currency,
    salaryCurrency: 'UZS',
    fxRates: fx.publicInfo().rates
  };

  // Delivery-voronka sdelkalari ham natija bo'yicha ajratiladi: ochig'i qoladi
  // `only` — qayta hisoblashda faqat avval shu davrga tegishli yozuvlar
  const keep = (set) => (r) => !set || set.has(r.id);
  return {
    summary, startDate,
    deals: tagged.filter(d => d.outcome !== 'open').filter(keep(only && only.deals)),
    carried: open.length,
    newLeads: sales.filter(d => d.isNew).length,
    expenseIds: expenses.filter(keep(only && only.expenses)).map(e => e.id),
    doneTaskIds: doneTasks.filter(keep(only && only.tasks)).map(t => t.id)
  };
}

async function suggestTitle(tenantId, endDate) {
  const base = monthTitle(endDate);
  const same = await prisma.closedPeriod.count({ where: { tenantId, month: monthKey(endDate) } });
  return same ? `${base} (${same + 1})` : base;
}

/** "Oyni yopish" oynasi uchun: hozir yopilsa nima bo'lishi. */
async function preview(tenantId, endDateInput) {
  const endDate = resolveEndDate(endDateInput);
  const { summary, startDate, deals, carried, newLeads, expenseIds, doneTaskIds } = await collect(tenantId, endDate);
  return {
    endDate, startDate,
    title: await suggestTitle(tenantId, endDate),
    counts: { deals: deals.length, carried, newLeads, expenses: expenseIds.length, tasks: doneTaskIds.length },
    summary: publicSummary(summary)
  };
}

/** Ichki (_saved) maydonlarni brauzerga chiqarmaydi. */
function publicSummary(summary) {
  if (!summary || !Array.isArray(summary.managers)) return summary;
  return { ...summary, managers: summary.managers.map(({ _saved, ...m }) => m) };
}

async function updateInChunks(tx, model, ids, where, data) {
  let n = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const r = await tx[model].updateMany({ where: { ...where, id: { in: ids.slice(i, i + CHUNK) } }, data });
    n += r.count;
  }
  return n;
}

// Bir kompaniyada bir vaqtda bitta yopish/ochish amali (ikki marta bosish,
// ikki admin). Bitta server nusxasi uchun yetarli; bazadagi closedPeriodId:
// null sharti esa har qanday holatda yozuvni ikki davrga tushirmaydi.
const busy = new Set();
async function exclusive(tenantId, fn) {
  if (busy.has(tenantId)) throw new PeriodError('Oy yopish amali allaqachon bajarilmoqda — biroz kuting', 409);
  busy.add(tenantId);
  try { return await fn(); } finally { busy.delete(tenantId); }
}

/** Davrni tranzaksiya ichida yozadi: hisobot + yozuvlarni tarixga o'tkazish. */
async function writePeriod(tx, { tenantId, userId, title, note, summary, startDate, endDate, deals, expenseIds, doneTaskIds, resetSalaries, closedAt }) {
  const period = await tx.closedPeriod.create({
    data: {
      tenantId, title, month: summary.month, startDate, endDate, note,
      summary: JSON.stringify(summary), closedById: userId || null, ...(closedAt ? { closedAt } : {})
    }
  });
  const open = { tenantId, closedPeriodId: null };

  // Sdelkalar: bosqich nomi va natija shu paytdagi holatida muzlatiladi
  const groups = new Map();
  for (const d of deals) {
    const stageName = d.stage ? d.stage.name : null;
    const key = `${stageName}\u0000${d.outcome}`;
    if (!groups.has(key)) groups.set(key, { stageName, outcome: d.outcome, ids: [] });
    groups.get(key).ids.push(d.id);
  }
  let dealsCount = 0;
  for (const g of groups.values()) {
    dealsCount += await updateInChunks(tx, 'deal', g.ids, open, {
      closedPeriodId: period.id, archivedStageName: g.stageName, archivedOutcome: g.outcome
    });
  }
  const expensesCount = await updateInChunks(tx, 'expense', expenseIds, open, { closedPeriodId: period.id });
  const tasksCount = await updateInChunks(tx, 'task', doneTaskIds, open, { closedPeriodId: period.id });

  // Hisob-kitob tugadi: avans/bonus/qo'lda KPI yangi oy uchun nolga
  // qaytadi (asosiy oylik qoladi). Eski qiymatlar hisobotda saqlangan.
  if (resetSalaries) {
    await tx.managerSalary.updateMany({ where: { tenantId }, data: { advance: 0, bonus: 0, kpiBonus: 0 } });
  }

  return tx.closedPeriod.update({ where: { id: period.id }, data: { dealsCount, expensesCount, tasksCount } });
}

/**
 * Oyni yopadi. Bitta tranzaksiya: yo hammasi tarixga o'tadi, yo hech narsa.
 * @param {{tenantId:number, userId?:number, endDate?:string, title?:string, note?:string, resetSalaries?:boolean,
 *   endAt?:Date, auto?:boolean, historical?:boolean}} p  endAt/auto/historical — faqat runAutoClose uchun
 */
function closePeriod({ tenantId, userId, endDate: endDateInput, title, note, resetSalaries = true, endAt, auto = false, historical = false }) {
  return exclusive(tenantId, async () => {
    const endDate = endAt || resolveEndDate(endDateInput);
    const { summary, startDate, deals, newLeads, expenseIds, doneTaskIds } = await collect(tenantId, endDate, { historical });
    if (!deals.length && !newLeads && !expenseIds.length && !doneTaskIds.length) {
      throw new PeriodError("Yopish uchun ma'lumot yo'q — bu davrda sdelka, xarajat yoki bajarilgan vazifa topilmadi");
    }
    summary.salariesReset = !!resetSalaries;
    summary.auto = !!auto;
    const cleanTitle = (typeof title === 'string' && title.trim() ? title.trim() : await suggestTitle(tenantId, endDate)).replace(/[<>]/g, '').slice(0, 80);
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim().replace(/[<>]/g, '').slice(0, 1000) : null;

    return prisma.$transaction(async (tx) => {
      if (auto) {
        // Deploy paytida eski va yangi nusxa birga ishlashi mumkin: oyni bitta
        // nusxa yopadi (`busy` faqat bitta jarayon ichida ishlaydi)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(7301, ${tenantId}::int)::text`;
        const done = await tx.closedPeriod.findFirst({ where: { tenantId, endDate: { gte: endDate } }, select: { id: true } });
        if (done) throw new PeriodError('Bu oy allaqachon yopilgan', 409);
      }
      return writePeriod(tx, { tenantId, userId, title: cleanTitle, note: cleanNote, summary, startDate, endDate, deals, expenseIds, doneTaskIds, resetSalaries });
    }, { timeout: 60000, maxWait: 15000 });
  });
}

function parseSummary(raw) {
  try { return JSON.parse(raw) || {}; } catch (_) { return {}; }
}

/**
 * Yopilgan oyni qayta ochadi (xato yopilgan bo'lsa). Faqat ENG OXIRGI
 * yopilgan oy uchun: o'rtadagisini ochish keyingi oylar hisobotini buzardi.
 * Yozuvlar voronkaga qaytadi, oylik kartochkalari o'sha paytdagi holatiga
 * tiklanadi, hisobot o'chiriladi.
 */
function reopenPeriod(tenantId, periodId, { now = new Date() } = {}) {
  return exclusive(tenantId, async () => {
    const period = await prisma.closedPeriod.findFirst({ where: { id: periodId, tenantId } });
    if (!period) throw new PeriodError('Yopilgan oy topilmadi', 404);
    const latest = await prisma.closedPeriod.findFirst({ where: { tenantId }, orderBy: [{ closedAt: 'desc' }, { id: 'desc' }] });
    if (!latest || latest.id !== period.id) {
      throw new PeriodError("Faqat eng oxirgi yopilgan oyni qayta ochish mumkin");
    }
    const summary = parseSummary(period.summary);

    return prisma.$transaction(async (tx) => {
      const mine = { tenantId, closedPeriodId: period.id };
      const deals = await tx.deal.updateMany({ where: mine, data: { closedPeriodId: null, archivedStageName: null, archivedOutcome: null } });
      const expenses = await tx.expense.updateMany({ where: mine, data: { closedPeriodId: null } });
      const tasks = await tx.task.updateMany({ where: mine, data: { closedPeriodId: null } });
      if (summary.salariesReset && Array.isArray(summary.managers)) {
        for (const m of summary.managers) {
          if (!m._saved) continue;
          await tx.managerSalary.updateMany({
            where: { tenantId, managerId: m.id },
            data: { advance: m._saved.advance || 0, bonus: m._saved.bonus || 0, kpiBonus: m._saved.kpiBonus || 0 }
          });
        }
      }
      await tx.closedPeriod.delete({ where: { id: period.id } });
      // Admin ataylab ochdi — avtomatik yopish shu oy davomida qayta yopmasin
      const paused = await tx.companySettings.updateMany({ where: { tenantId }, data: { periodAutoPausedMonth: monthKey(now) } });
      if (!paused.count) await tx.companySettings.create({ data: { tenantId, periodAutoPausedMonth: monthKey(now) } });
      return { title: period.title, deals: deals.count, expenses: expenses.count, tasks: tasks.count };
    }, { timeout: 60000, maxWait: 15000 });
  });
}

/**
 * Tarixdagi bitta sdelkani joriy voronkaga qaytaradi (mijoz qayta
 * murojaat qildi). Bosqichi o'chirilgan bo'lsa — voronkaning birinchi
 * bosqichiga tushadi. Yopilgan oy hisoboti o'zgarmaydi (u muzlatilgan).
 */
async function restoreDeal(tenantId, dealId) {
  const deal = await prisma.deal.findFirst({
    where: { id: dealId, tenantId, closedPeriodId: { not: null } },
    select: { id: true, stageId: true, pipelineId: true }
  });
  if (!deal) throw new PeriodError('Sdelka tarixda topilmadi', 404);

  const data = { closedPeriodId: null, archivedStageName: null, archivedOutcome: null, stageUpdatedAt: new Date() };
  const stage = deal.stageId ? await prisma.pipelineStage.findFirst({ where: { id: deal.stageId, tenantId }, select: { id: true } }) : null;
  if (!stage) {
    const pipeline = (deal.pipelineId && await prisma.pipeline.findFirst({ where: { id: deal.pipelineId, tenantId }, select: { id: true } }))
      || await prisma.pipeline.findFirst({ where: { tenantId }, orderBy: [{ isDefault: 'desc' }, { id: 'asc' }], select: { id: true } });
    const first = pipeline && await prisma.pipelineStage.findFirst({
      where: { tenantId, pipelineId: pipeline.id }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true }
    });
    if (first) { data.stageId = first.id; data.pipelineId = pipeline.id; data.status = 'new'; }
  }
  // updateMany + closedPeriodId sharti: parallel so'rov ikki marta qaytarmasin
  const r = await prisma.deal.updateMany({ where: { id: deal.id, tenantId, closedPeriodId: { not: null } }, data });
  if (!r.count) throw new PeriodError('Sdelka allaqachon qaytarilgan', 409);
  return prisma.deal.findUnique({ where: { id: deal.id }, select: { id: true, title: true, productName: true, stageId: true, pipelineId: true } });
}

const monthEndOf = (y, m) => new Date(y, m + 1, 0, 23, 59, 59, 999);

/** Bitta kompaniyada yopilmagan o'tgan oylarni ketma-ket yopadi. */
async function autoCloseTenant(tenantId, now) {
  const settings = await prisma.companySettings.findFirst({ where: { tenantId }, select: { periodAutoPausedMonth: true } });
  if (settings && settings.periodAutoPausedMonth === monthKey(now)) return [];

  const lastMonthEnd = monthEndOf(now.getFullYear(), now.getMonth() - 1);
  const last = await prisma.closedPeriod.findFirst({ where: { tenantId }, orderBy: { endDate: 'desc' }, select: { endDate: true } });
  if (last && last.endDate >= lastMonthEnd) return [];

  let from = last ? new Date(last.endDate.getTime() + 1) : null;
  if (!from) {
    const open = { where: { tenantId, closedPeriodId: null }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } };
    const firsts = await Promise.all([prisma.deal.findFirst(open), prisma.expense.findFirst(open), prisma.task.findFirst({ ...open, where: { ...open.where, boardId: null } })]);
    const times = firsts.filter(Boolean).map(r => new Date(r.createdAt).getTime());
    if (!times.length) return [];
    from = new Date(Math.min(...times));
  }

  const closed = [];
  for (let e = monthEndOf(from.getFullYear(), from.getMonth()); e <= lastMonthEnd; e = monthEndOf(e.getFullYear(), e.getMonth() + 1)) {
    // Oylik kartochkasi faqat oxirgi oyga tegishli: undan oldingilarda oylik
    // noma'lum (hisoblanmaydi) va kartochka nolga qaytarilmaydi
    const isLast = e.getTime() === lastMonthEnd.getTime();
    try {
      closed.push(await closePeriod({
        tenantId, endAt: e, auto: true, historical: !isLast, resetSalaries: isLast,
        note: isLast ? 'Avtomatik yopildi' : "Avtomatik yopildi (ish haqi bu oy uchun hisoblanmagan)"
      }));
    } catch (err) {
      if (err instanceof PeriodError) continue;   // bo'sh oy yoki boshqa nusxa yopib bo'lgan
      throw err;
    }
  }
  return closed;
}

/**
 * 1-versiyadagi avtomatik yopilgan oylarni tuzatadi (bir martalik, takror
 * chaqirish xavfsiz). U versiya natijani eskirgan deal.status bo'yicha ham
 * aniqlagan: ekranda "Qayta aloqa" va boshqa ochiq ustunlarda turgan, lekin
 * statusi 'lost'/'won' bo'lib qolgan lidlar tarixga ketib qolgan.
 *
 * Bitta tranzaksiyada: shu davrlarning yozuvlari ochiladi, davrlar o'chiriladi
 * va AYNAN o'sha yozuvlar bilan (yangi qoida bo'yicha) qayta yopiladi —
 * ochiq ustundagi lid voronkada qoladi. Oylik o'sha oy yopilgan paytdagi
 * holatidan olinadi va kartochkalar QAYTA nolga tushirilmaydi.
 * Oxirgi avtomatik davrlardan keyin qo'lda yopilgan oy bo'lsa — tegilmaydi.
 */
function repairAutoPeriods(tenantId) {
  return exclusive(tenantId, async () => {
    const all = await prisma.closedPeriod.findMany({ where: { tenantId }, orderBy: [{ endDate: 'asc' }, { id: 'asc' }] });
    const isOld = (p) => { const s = parseSummary(p.summary); return s.auto === true && (Number(s.version) || 1) < 2; };
    const first = all.findIndex(isOld);
    if (first < 0) return null;
    const bad = all.slice(first);
    if (!bad.every(isOld)) {
      console.warn(`[Tarix] Tenant ${tenantId}: eski avtomatik davrlardan keyin qo'lda yopilgan oy bor — tuzatish o'tkazib yuborildi`);
      return null;
    }

    // Noto'g'ri ketgan lid bormi: tarixda, lekin bosqichi ochiq (yoki natijasi boshqa)
    const archived = await prisma.deal.findMany({
      where: { tenantId, closedPeriodId: { in: bad.map(p => p.id) } },
      select: { id: true, status: true, archivedOutcome: true, stage: { select: { isWon: true, isLost: true, statusType: true, kind: true } } }
    });
    const wrong = archived.filter(d => outcomeOf(d) !== d.archivedOutcome).length;
    if (!wrong) {
      // Hammasi to'g'ri — faqat versiyani belgilaymiz, ma'lumot ko'chirilmaydi
      for (const p of bad) {
        const s = parseSummary(p.summary);
        s.version = SUMMARY_VERSION;
        await prisma.closedPeriod.update({ where: { id: p.id }, data: { summary: JSON.stringify(s) } });
      }
      return { tenantId, restored: 0, wrong: 0, periods: [] };
    }

    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(7301, ${tenantId}::int)::text`;
      const plan = [];
      for (const p of bad) {
        const where = { tenantId, closedPeriodId: p.id };
        const [d, e, t] = await Promise.all([
          tx.deal.findMany({ where, select: { id: true } }),
          tx.expense.findMany({ where, select: { id: true } }),
          tx.task.findMany({ where, select: { id: true } })
        ]);
        plan.push({ p, s: parseSummary(p.summary), deals: new Set(d.map(x => x.id)), expenses: new Set(e.map(x => x.id)), tasks: new Set(t.map(x => x.id)) });
      }
      const ids = bad.map(p => p.id);
      const before = plan.reduce((n, x) => n + x.deals.size, 0);
      await tx.deal.updateMany({ where: { tenantId, closedPeriodId: { in: ids } }, data: { closedPeriodId: null, archivedStageName: null, archivedOutcome: null } });
      await tx.expense.updateMany({ where: { tenantId, closedPeriodId: { in: ids } }, data: { closedPeriodId: null } });
      await tx.task.updateMany({ where: { tenantId, closedPeriodId: { in: ids } }, data: { closedPeriodId: null } });
      await tx.closedPeriod.deleteMany({ where: { tenantId, id: { in: ids } } });

      const rebuilt = [];
      for (const x of plan) {
        const historical = !!x.s.payrollSkipped;
        const salarySnapshot = new Map();
        for (const m of (historical ? [] : x.s.managers || [])) {
          salarySnapshot.set(m.id, {
            sal: m._saved ? { baseSalary: m.baseSalary || 0, advance: m.advance || 0, bonus: m.bonus || 0, kpiBonus: m._saved.kpiBonus || 0 } : null,
            totalFines: m.totalFines || 0
          });
        }
        const c = await collect(tenantId, x.p.endDate, {
          historical, salarySnapshot: historical ? null : salarySnapshot, only: { deals: x.deals, expenses: x.expenses, tasks: x.tasks }
        }, tx);
        c.summary.salariesReset = !!x.s.salariesReset;
        c.summary.auto = true;
        c.summary.repairedAt = new Date().toISOString();
        rebuilt.push(await writePeriod(tx, {
          tenantId, userId: x.p.closedById, title: x.p.title, note: x.p.note, summary: c.summary,
          startDate: c.startDate, endDate: x.p.endDate, deals: c.deals, expenseIds: c.expenseIds, doneTaskIds: c.doneTaskIds,
          resetSalaries: false, closedAt: x.p.closedAt
        }));
      }
      const after = rebuilt.reduce((n, p) => n + p.dealsCount, 0);
      return { tenantId, restored: before - after, wrong, periods: rebuilt };
    }, { timeout: 120000, maxWait: 15000 });
  });
}

/**
 * Har oyning 1-kuni (va server o'chiq qolgan bo'lsa — yoqilganda) o'tgan
 * oylarni yopadi. Takror chaqirish xavfsiz: yopilgan oy qayta yopilmaydi.
 * @returns {Promise<Array>} yangi yopilgan davrlar
 */
async function runAutoClose({ now = new Date(), tenantId } = {}) {
  // Tarif har tenantning o'zidan (Tenant.plan): SaaS'da bitta serverda har xil
  // tarifdagi kompaniyalar bo'ladi — "Tarix" moduli yo'q tenantga tegilmaydi.
  const where = tenantId ? { id: tenantId } : {};
  const tenants = await prisma.tenant.findMany({ where, select: { id: true, plan: true, trialEndsAt: true, isDemo: true } });
  const all = [];
  for (const t of tenants) {
    if (!edition.hasModule('history', t)) continue;
    await edition.runWithTenant(t, async () => {
      try {
        const fixed = await repairAutoPeriods(t.id);
        if (fixed) console.log(`[Tarix] Tenant ${t.id}: tekshiruv — noto'g'ri tasniflangan ${fixed.wrong} ta sdelka; ${fixed.periods.length} ta davr qayta hisoblandi; ${fixed.restored} ta lid voronkaga qaytdi`);
      } catch (e) { console.error(`[Tarix] Tenant ${t.id}: tuzatishda xato:`, e.message); }
      try { all.push(...await autoCloseTenant(t.id, now)); }
      catch (e) { console.error(`[Tarix] Tenant ${t.id}: oyni avtomatik yopib bo'lmadi:`, e.message); }
    });
  }
  return all;
}

module.exports = {
  preview, closePeriod, reopenPeriod, restoreDeal, runAutoClose, repairAutoPeriods,
  publicSummary, parseSummary, resolveEndDate, monthKey, monthTitle, PeriodError,
  __collect: collect
};
