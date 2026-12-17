require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

// Model delegates the app expects to exist on the generated Prisma Client.
// Keep this list in sync with prisma/schema.prisma model names (lowerCamelCase).
const EXPECTED_MODELS = [
  'user', 'client', 'pipeline', 'pipelineStage', 'deal',
  'activityLog', 'expense', 'task', 'companySettings',
  'installment', 'shopir', 'ishonchFilial',
  'company', 'contact', 'dealStageHistory',
  'tenant', 'userSessionLog',
  'taskBoard', 'taskColumn', 'taskChecklistItem', 'taskComment', 'taskAttachment', 'taskActivity', 'taskLabel',
  'closedPeriod', 'dealPayment', 'exchangeRate'
];

// Query methods we stub on a "broken" model delegate so any call site
// (findMany/findUnique/create/update/delete/...) fails the same clean way
// instead of throwing "Cannot read properties of undefined".
const DELEGATE_METHODS = [
  'findMany', 'findUnique', 'findFirst', 'create', 'createMany',
  'update', 'updateMany', 'upsert', 'delete', 'deleteMany',
  'count', 'aggregate', 'groupBy'
];

// Mutating methods we auto-heal against "Unknown argument" errors caused by
// a stale generated client (schema.prisma has the field, but the client was
// generated before that field existed — e.g. Deal.pipelineId, Client.companyAddress).
const MUTATING_METHODS = ['create', 'update', 'upsert', 'createMany', 'updateMany'];

// Deep-clones args while preserving Date instances. JSON.parse(JSON.stringify())
// would corrupt Date objects (e.g. deadline, dueDate) into strings, which then
// fail Prisma's own type validation — so we walk the object graph manually.
function deepCloneArgs(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(deepCloneArgs);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = deepCloneArgs(value[key]);
    return out;
  }
  return value;
}

// Recursively deletes every occurrence of `fieldName` in the args tree
// (data blocks, select/include, nested relation create/connect/update
// objects, etc.). Returns true if at least one occurrence was removed.
//
// XAVFSIZLIK: `where` (va unga teng `cursor`) ichiga KIRILMAYDI. Filtrdan
// maydon olib tashlash so'rovni jimgina KENGAYTIRADI: deleteMany({ where:
// { tenantId } }) — deleteMany({}) ga, ya'ni BARCHA kompaniyalarning
// yozuvlarini o'chirishga aylanadi (tenantId ustuni yo'q jadvalda aynan
// shunday bo'ldi). O'qishda esa boshqa kompaniya ma'lumoti chiqib ketadi.
// Filtrdagi noma'lum maydon — kodda xato; uni yashirmasdan xato qaytaramiz.
// `skipKeys` — bu kalitlar ostiga KIRILMAYDI (yozuv so'rovlarida `where`/
// `cursor` shu ro'yxatga o'tadi: filtr maydonini olib tashlash amalni
// KENGAYTIRADi va boshqa yozuvlarga tegib ketadi).
function stripFieldDeep(obj, fieldName, skipKeys) {
  let stripped = false;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (stripFieldDeep(item, fieldName, skipKeys)) stripped = true;
    }
    return stripped;
  }
  if (obj && typeof obj === 'object' && !(obj instanceof Date)) {
    if (Object.prototype.hasOwnProperty.call(obj, fieldName)) {
      delete obj[fieldName];
      stripped = true;
    }
    for (const key of Object.keys(obj)) {
      if (skipKeys && skipKeys.has(key)) continue;
      if (stripFieldDeep(obj[key], fieldName, skipKeys)) stripped = true;
    }
  }
  return stripped;
}

// ═══════════════════════════════════════════════════════════════════
//  "OCHIQ DAVR" FILTRI — OY YOPISH (TARIX)
//
//  Oy yopilganda sdelka / vazifa / xarajat O'CHIRILMAYDI: ularga
//  closedPeriodId qo'yiladi (qarang: prisma/schema.prisma → ClosedPeriod,
//  src/services/periodClose.js). Kundalik ish esa faqat ochiq davr
//  (closedPeriodId = null) bilan bo'lishi kerak: voronka, ro'yxatlar,
//  tahlil paneli, KPI, qidiruv, eksport, AI — hammasi.
//
//  Bu shartni 200 dan ortiq so'rovga qo'lda yozish o'rniga (va bittasini
//  unutib, yopilgan oy sdelkalari voronkaga "qaytib chiqishi" xavfi
//  o'rniga) filtr SHU YERDA, bitta joyda qo'shiladi:
//
//   • deal/task/expense ustidagi o'qish so'rovlari (findMany, findFirst,
//     count, aggregate, groupBy) → where'ga closedPeriodId: null;
//   • boshqa model orqali ichma-ich o'qish (include/select: { deals },
//     _count: { select: { deals } }) → o'sha munosabatga ham xuddi shu shart.
//
//  QACHON QO'SHILMAYDI:
//   • so'rov closedPeriodId'ni O'ZI ko'rsatgan bo'lsa (Tarix bo'limi:
//     { closedPeriodId: 7 }; "hamma davr": { ...ALL_PERIODS });
//   • findUnique (id bo'yicha aniq yozuv) va barcha YOZISH amallari —
//     masalan xodim o'chirilganda uning eski sdelkalari ham bo'shatilishi
//     kerak; filtr yozishni toraytirsa yopilgan oyda osilgan havola qolardi;
//   • interaktiv tranzaksiya ichidagi `tx.*` (u alohida klient) — u yerda
//     so'rovlar aniq id bo'yicha ishlaydi.
// ═══════════════════════════════════════════════════════════════════
const PERIOD_FIELD = 'closedPeriodId';
const PERIOD_MODELS = new Set(['deal', 'task', 'expense']);
// Deal[] / Task[] / Expense[] ga olib boradigan munosabat nomlari
// (schema.prisma'dagi barcha modellar bo'yicha).
const PERIOD_RELATIONS = new Set(['deals', 'dealOwners', 'tasks', 'tasksCreated', 'tasksTenant', 'expenses']);
const PERIOD_SCOPED_READS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'count', 'aggregate', 'groupBy']);
const PERIOD_NESTED_READS = new Set([...PERIOD_SCOPED_READS, 'findUnique', 'findUniqueOrThrow']);

/** "Hamma davr" belgisi: where'ga yoyilsa filtr qo'shilmaydi (zaxira nusxa, yaxlitlik tekshiruvi). */
const ALL_PERIODS = Object.freeze({ [PERIOD_FIELD]: undefined });

function mentionsPeriod(node) {
  if (!node || typeof node !== 'object' || node instanceof Date) return false;
  if (Array.isArray(node)) return node.some(mentionsPeriod);
  if (Object.prototype.hasOwnProperty.call(node, PERIOD_FIELD)) return true;
  return Object.keys(node).some(k => mentionsPeriod(node[k]));
}

function withOpenPeriod(where) {
  if (mentionsPeriod(where)) return where;
  return { ...(where || {}), [PERIOD_FIELD]: null };
}

// include / select daraxtini aylanib, davrli munosabatlarga filtr qo'shadi.
// Hech narsa o'zgarmasa AYNAN o'sha obyektni qaytaradi (keraksiz nusxa yo'q).
function scopeSelection(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
  let out = node;
  const set = (k, v) => { if (out === node) out = { ...node }; out[k] = v; };
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (key === '_count') {
      if (v && typeof v === 'object' && v.select && typeof v.select === 'object') {
        let sel = v.select;
        for (const rel of Object.keys(v.select)) {
          if (!PERIOD_RELATIONS.has(rel)) continue;
          const rv = v.select[rel];
          if (rv === true) {
            if (sel === v.select) sel = { ...v.select };
            sel[rel] = { where: { [PERIOD_FIELD]: null } };
          } else if (rv && typeof rv === 'object' && !mentionsPeriod(rv.where)) {
            if (sel === v.select) sel = { ...v.select };
            sel[rel] = { ...rv, where: withOpenPeriod(rv.where) };
          }
        }
        if (sel !== v.select) set(key, { ...v, select: sel });
      }
      continue;
    }
    if (v === true && PERIOD_RELATIONS.has(key)) {
      set(key, { where: { [PERIOD_FIELD]: null } });
    } else if (v && typeof v === 'object') {
      let nv = scopeNested(v);
      if (PERIOD_RELATIONS.has(key) && !mentionsPeriod(nv.where)) nv = { ...nv, where: withOpenPeriod(nv.where) };
      if (nv !== v) set(key, nv);
    }
  }
  return out;
}

function scopeNested(args) {
  if (!args || typeof args !== 'object') return args;
  let out = args;
  for (const k of ['include', 'select']) {
    if (args[k] && typeof args[k] === 'object') {
      const scoped = scopeSelection(args[k]);
      if (scoped !== args[k]) { if (out === args) out = { ...args }; out[k] = scoped; }
    }
  }
  return out;
}

function applyOpenPeriodScope(modelName, methodName, args) {
  if (!PERIOD_NESTED_READS.has(methodName)) return args;
  let out = scopeNested(args);
  if (PERIOD_MODELS.has(modelName) && PERIOD_SCOPED_READS.has(methodName)) {
    const where = out && out.where;
    if (!mentionsPeriod(where)) out = { ...(out || {}), where: withOpenPeriod(where) };
  }
  return out;
}

const ALL_HEALABLE_METHODS = [
  'findMany', 'findUnique', 'findFirst', 'count', 'aggregate', 'groupBy',
  'create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'
];

// Wraps a model delegate's method so that if the live (possibly stale) Prisma client
// rejects the call with "Unknown argument `X`" or "Unknown field `X`" or "no such column: X" — meaning
// schema.prisma defines field X or code queries field X but the generated client or DB predates it —
// we strip X from the payload/query/select/include/where and retry, instead of crashing the request.
function wrapAutoHealingMethod(originalFn, modelName, methodName) {
  const maxAttempts = 6;
  return async function (args) {
    let currentArgs = args;
    // BUG WORKAROUND: the query engine occasionally mis-detects a mutating
    // call's Checked-vs-Unchecked input shape on the FIRST invocation after
    // certain prior queries in the same long-running process, throwing a
    // spurious "Unknown argument `X`" for a field that genuinely exists in
    // schema.prisma (verified: a brand-new process with the identical args
    // always succeeds). A single unmodified retry clears it — so we try
    // that once, before ever assuming the field is really stale and
    // stripping real data from the request.
    let blindRetryUsed = false;
    for (let attempt = 0; attempt <= maxAttempts; attempt++) {
      try {
        return await originalFn(currentArgs);
      } catch (err) {
        const message = err && err.message ? String(err.message) : '';
        let fieldName = null;

        const argMatch = message.match(/Unknown (?:argument|field) [`'"]([a-zA-Z0-9_]+)[`'"]/i);
        if (argMatch) {
          fieldName = argMatch[1];
        } else {
          const colMatch = message.match(/(?:column|such column:?)\s+[`'"a-zA-Z0-9_.]*?([a-zA-Z0-9_]+)[`'"]?\s*(?:does not exist|in the current database)?/i);
          if (colMatch) {
            fieldName = colMatch[1];
          }
        }

        if (!fieldName || attempt === maxAttempts) throw err;

        if (!blindRetryUsed) {
          blindRetryUsed = true;
          continue;
        }

        // Kompaniya chegarasi hech qachon "davolanmaydi": tenantId yo'qolsa
        // so'rov boshqa kompaniyalarga ham tegadi.
        if (fieldName === 'tenantId') throw err;

        // Yozuv (delete/update/upsert) so'rovida `where`/`cursor` ichidan
        // maydon olib tashlash amalni KENGAYTIRADi — deleteMany({where:{x}})
        // deleteMany({}) ga aylanib, boshqa kompaniyalarnikini ham o'chiradi.
        // Shuning uchun yozuvda filtrga tegilmaydi. O'qishda esa filtr
        // maydonini tashlab qo'yish faqat shu tenant ichida ko'proq natija
        // beradi (tenantId baribir joyida), xavfsiz — eski xatti-harakat.
        const isWrite = ['delete', 'deleteMany', 'update', 'updateMany', 'upsert'].includes(methodName);
        const skipKeys = isWrite ? new Set(['where', 'cursor']) : null;

        const cloned = deepCloneArgs(currentArgs);
        const didStrip = stripFieldDeep(cloned, fieldName, skipKeys);
        if (!didStrip) throw err;

        console.warn(
          `[Database] "${modelName}.${methodName}": auto-healing stripped missing field "${fieldName}" (${attempt + 1}/${maxAttempts}).`
        );
        currentArgs = cloned;
      }
    }
  };
}

class PrismaClientOutOfSyncError extends Error {
  constructor(modelName) {
    super(
      `Ma'lumotlar bazasi mijozi eskirgan: "${modelName}" modeli topilmadi. ` +
      `Iltimos serverda "npx prisma generate" buyrug'ini ishga tushiring va serverni qayta ishga tushiring.`
    );
    this.name = 'PrismaClientOutOfSyncError';
    this.code = 'PRISMA_CLIENT_OUT_OF_SYNC';
    this.status = 503;
  }
}

// Builds a stand-in for a missing/broken model delegate. Every query method
// rejects with a clean, actionable error instead of crashing the process.
function buildBrokenModelStub(modelName) {
  const stub = {};
  for (const method of DELEGATE_METHODS) {
    stub[method] = () => Promise.reject(new PrismaClientOutOfSyncError(modelName));
  }
  return stub;
}

// Prisma ulanish havzasi (connection pool).
//
// MUAMMO: standart havza hajmi = protsessor yadrolari × 2 + 1 (odatda
// 9-17 ta ulanish), kutish muddati esa 10 soniya. Ko'p so'rov bir vaqtda
// kelganda (masalan admin 50 ta xodimni birdan qo'shsa — har biri
// bcrypt bilan parol xeshlaydi va ulanishni uzoq ushlab turadi) havza
// tugab, so'rovlar "timeout exceeded when trying to connect" bilan
// 500 qaytarardi. Stress-testda 500 ta operatordan 127 tasi shu sababli
// yaratilmay qolgan edi.
//
// Endi havza kattaroq va kutish muddati uzunroq. Qiymatlarni muhit
// o'zgaruvchisi orqali ham sozlash mumkin (Railway'da baza rejasiga
// qarab), lekin standart qiymat oddiy yuklama uchun yetarli.
function ulanishManzili() {
  const asl = process.env.DATABASE_URL;
  if (!asl) return undefined;
  try {
    const u = new URL(asl);
    if (!u.searchParams.has('connection_limit')) {
      u.searchParams.set('connection_limit', process.env.DB_POOL_SIZE || '10');
    }
    if (!u.searchParams.has('pool_timeout')) {
      u.searchParams.set('pool_timeout', process.env.DB_POOL_TIMEOUT || '30');
    }
    return u.toString();
  } catch (e) {
    return asl;   // manzil g'ayrioddiy bo'lsa — tegmaymiz
  }
}

function createSafePrismaClient() {
  let client;
  try {
    const url = ulanishManzili();
    client = new PrismaClient({
      ...(url ? { datasources: { db: { url } } } : {}),
      log: process.env.NODE_ENV === 'development'
        ? ['query', 'error', 'warn']
        : ['error']
    });
  } catch (e) {
    console.error('[Database] PrismaClient yaratilmadi:', e.message);
    client = {};
  }

  const missing = [];
  for (const modelName of EXPECTED_MODELS) {
    const delegate = client[modelName];
    const looksValid = delegate && typeof delegate.findMany === 'function';
    if (!looksValid) {
      missing.push(modelName);
      client[modelName] = buildBrokenModelStub(modelName);
    }
  }

  if (missing.length) {
    console.error(
      '\n' +
      '========================================================================\n' +
      '⚠️  PRISMA CLIENT ESKIRGAN (out of sync with schema.prisma)\n' +
      `   Quyidagi modellar generatsiya qilingan clientda topilmadi: ${missing.join(', ')}\n` +
      '   Bu ularga tegishli so\'rovlar 503 xatosi qaytarishiga olib keladi,\n' +
      '   server esa ishlashda davom etadi (crash bo\'lmaydi).\n' +
      '   TUZATISH: terminalda quyidagini ishga tushiring:\n' +
      '     npx prisma generate && npm run dev  (yoki serverni qayta ishga tushiring)\n' +
      '========================================================================\n'
    );
  }

  // Auto-heal unknown field / argument errors on every valid model delegate's query and mutating methods
  for (const modelName of EXPECTED_MODELS) {
    if (missing.includes(modelName)) continue;
    const delegate = client[modelName];
    if (!delegate) continue;
    for (const method of ALL_HEALABLE_METHODS) {
      if (typeof delegate[method] === 'function') {
        const original = delegate[method].bind(delegate);
        // Avval "ochiq davr" filtri qo'shiladi, keyin auto-heal o'raydi:
        // baza hali closedPeriodId ustunini olmagan bo'lsa (deploy'ning
        // birinchi soniyalari) auto-heal uni o'qishdan olib tashlaydi.
        const scoped = PERIOD_NESTED_READS.has(method)
          ? (args) => original(applyOpenPeriodScope(modelName, method, args))
          : original;
        delegate[method] = wrapAutoHealingMethod(scoped, modelName, method);
      }
    }
    for (const method of ['findFirstOrThrow', 'findUniqueOrThrow']) {
      if (typeof delegate[method] === 'function') {
        const original = delegate[method].bind(delegate);
        delegate[method] = (args) => original(applyOpenPeriodScope(modelName, method, args));
      }
    }
  }

  // Guard top-level helpers too, in case construction failed entirely.
  if (typeof client.$disconnect !== 'function') {
    client.$disconnect = () => Promise.resolve();
  }
  const originalTransaction = typeof client.$transaction === 'function' ? client.$transaction.bind(client) : null;
  client.$transaction = async (arg, options) => {
    if (typeof arg === 'function') {
      if (originalTransaction) return originalTransaction(arg, options);
      return arg(client);
    }
    if (Array.isArray(arg)) {
      if (originalTransaction) {
        try {
          return await originalTransaction(arg, options);
        } catch (err) {
          if (err.message && err.message.includes('Prisma Client promises')) {
            return await originalTransaction(async (tx) => {
              const results = [];
              for (const item of arg) {
                results.push(await item);
              }
              return results;
            }, options);
          }
          throw err;
        }
      }
      const results = [];
      for (const p of arg) {
        results.push(await p);
      }
      return results;
    }
    if (originalTransaction) return originalTransaction(arg, options);
    throw new PrismaClientOutOfSyncError('$transaction');
  };
  if (typeof client.$executeRawUnsafe !== 'function') {
    client.$executeRawUnsafe = () => Promise.reject(new PrismaClientOutOfSyncError('$executeRawUnsafe'));
  }
  if (typeof client.$queryRawUnsafe !== 'function') {
    client.$queryRawUnsafe = () => Promise.reject(new PrismaClientOutOfSyncError('$queryRawUnsafe'));
  }

  return client;
}

const prisma = createSafePrismaClient();

// Sxema (DDL) bu yerda o'zgartirilmaydi: ilgari shu joyda har import'da xom
// `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` ro'yxati bajarilardi. Endi sxema
// faqat prisma/migrations/ orqali (scripts/migrate-deploy.js) boshqariladi.

// Handle graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n[Database] Closing Prisma connection...');
  try {
    await prisma.$disconnect();
  } catch (e) {
    // already a no-op stub or already disconnected — ignore
  }
  process.exit(0);
});

module.exports = prisma;
module.exports.PrismaClientOutOfSyncError = PrismaClientOutOfSyncError;
module.exports.ALL_PERIODS = ALL_PERIODS;
module.exports.__applyOpenPeriodScope = applyOpenPeriodScope; // testlar uchun
