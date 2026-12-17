// database.js o'rami: noma'lum maydonni "davolash" filtrni kengaytirmasligi kerak.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

// Faylni to'liq yuklamaymiz (bazaga ulanadi) — faqat ikki sof funksiyani ajratib olamiz.
const src = fs.readFileSync(path.join(__dirname, '../src/config/database.js'), 'utf8');
const pick = (start, end) => src.slice(src.indexOf(start), src.indexOf(end));
const code = pick('function deepCloneArgs', 'const ALL_HEALABLE_METHODS') + pick('function wrapAutoHealingMethod', 'class PrismaClientOutOfSyncError')
  + '\nmodule.exports = { stripFieldDeep, wrapAutoHealingMethod };';
const ctx = { module: {}, console: { warn() {} } };
vm.runInNewContext(code, ctx);
const { stripFieldDeep, wrapAutoHealingMethod } = ctx.module.exports;

module.exports = async function runDatabaseHealTests() {
  console.log('\n' + '='.repeat(50));
  console.log("🧪 BAZA O'RAMI — FILTR HECH QACHON KENGAYMAYDI");
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };
  const unknownArg = (f) => Object.assign(new Error('Unknown argument `' + f + '`. Available options are marked with ?.'), {});

  await test("1. deleteMany({ where: { tenantId } }) — tenantId olib tashlanmaydi, xato qaytadi", async () => {
    const calls = [];
    const del = wrapAutoHealingMethod(async (args) => { calls.push(JSON.stringify(args)); if (args.where && 'tenantId' in args.where) throw unknownArg('tenantId'); return { count: 999 }; }, 'taskColumn', 'deleteMany');
    await assert.rejects(() => del({ where: { tenantId: 2 } }));
    assert.ok(!calls.includes('{"where":{}}'), "where: {} bilan chaqirilmasligi kerak edi: " + calls.join(' | '));
  });

  await test("2. updateMany where'dagi boshqa noma'lum maydon ham olib tashlanmaydi", async () => {
    const calls = [];
    const upd = wrapAutoHealingMethod(async (args) => { calls.push(args); if ('archivedFlag' in args.where) throw unknownArg('archivedFlag'); return { count: 5 }; }, 'deal', 'updateMany');
    await assert.rejects(() => upd({ where: { id: 7, archivedFlag: true }, data: { amount: 1 } }));
    assert.ok(calls.every(c => 'archivedFlag' in c.where));
  });

  await test("3. data ichidagi eskirgan maydon avvalgidek olib tashlanadi (create ishlayveradi)", async () => {
    const create = wrapAutoHealingMethod(async (args) => { if ('oldColumn' in args.data) throw unknownArg('oldColumn'); return { id: 1, ...args.data }; }, 'deal', 'create');
    const r = await create({ data: { productName: 'X', oldColumn: 5 } });
    assert.strictEqual(r.productName, 'X');
    assert.ok(!('oldColumn' in r));
  });

  await test("4. tenantId data ichida bo'lsa ham olib tashlanmaydi", async () => {
    const calls = [];
    const create = wrapAutoHealingMethod(async (args) => { calls.push(args); if ('tenantId' in args.data) throw unknownArg('tenantId'); return { id: 1 }; }, 'x', 'create');
    await assert.rejects(() => create({ data: { tenantId: 3, name: 'a' } }));
    assert.ok(calls.every(c => 'tenantId' in c.data), 'tenantId siz qayta urinish bo\'ldi');
  });

  await test("5. Yozuvda stripFieldDeep where/cursor ichiga kirmaydi (skipKeys)", async () => {
    const a = { where: { f: 1, AND: [{ f: 2 }] }, cursor: { f: 3 }, data: { f: 4, nested: { create: { f: 5 } } } };
    stripFieldDeep(a, 'f', new Set(['where', 'cursor']));
    assert.deepStrictEqual(a, { where: { f: 1, AND: [{ f: 2 }] }, cursor: { f: 3 }, data: { nested: { create: {} } } });
  });

  await test("6. O'qishda where'dagi mavjud bo'lmagan maydon tashlanadi (findMany ishlaydi)", async () => {
    const calls = [];
    const find = wrapAutoHealingMethod(async (args) => { calls.push(JSON.parse(JSON.stringify(args))); if (args.where.OR && args.where.OR.some(o => 'city' in o)) throw unknownArg('city'); return [{ id: 1 }]; }, 'deal', 'findMany');
    const r = await find({ where: { tenantId: 5, OR: [{ productName: { contains: 'x' } }, { city: { contains: 'x' } }] } });
    assert.strictEqual(r.length, 1, "findMany natija qaytarishi kerak edi");
    assert.ok(calls.length >= 2, "qayta urinish bo'lishi kerak");
    assert.ok('tenantId' in calls[calls.length - 1].where, "o'qishda ham tenantId saqlanadi");
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + " ta baza o'rami testi yiqildi");
};
