/**
 * SDELKA FORMASI TARTIBI testlari ("Ma'lumot sozlash" → maydonlar tartibi).
 *
 *  • standart tartib — katalog tartibi, qo'lda qo'shilgan maydon "Izoh"dan oldin;
 *  • maydonni boshqa bo'limga ko'chirish va bo'limlar tartibi saqlanadi;
 *  • ishonchsiz kirim: notanish kalit/bo'lim tashlanadi, takror maydon bir
 *    marta qoladi, yetishmagan maydon o'z bo'limi oxiriga qo'shiladi;
 *  • o'chirilgan qo'lda maydon tartibdan ham chiqadi;
 *  • eski (tartibsiz) sozlama buzilmaydi; saqlash–o'qish bir xil natija beradi.
 */
const assert = require('assert');
const dealFields = require('../src/config/dealFields');

async function runDealFormLayoutTests() {
  console.log('\n==================================================');
  console.log('🧩 RUNNING DEAL FORM LAYOUT (MAYDONLAR TARTIBI) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  function test(name, fn) {
    try { fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }
  const all = (L) => L.groups.flatMap(g => L.fields[g]);
  const groupKeys = dealFields.katalog().map(g => g.key);

  test('standart tartib: katalog tartibi, bo\'limlar o\'z joyida', () => {
    const L = dealFields.standart().layout;
    assert.deepStrictEqual(L.groups, groupKeys);
    for (const g of dealFields.katalog()) assert.deepStrictEqual(L.fields[g.key], g.fields.map(f => f.key));
  });

  test('eski sozlama (tartibsiz) — standart tartib, boshqa sozlamalar saqlanadi', () => {
    const cfg = dealFields.oqi(JSON.stringify({ fields: { city: true }, labels: { productName: 'Tarif turi' } }));
    assert.deepStrictEqual(cfg.layout, dealFields.standart().layout);
    assert.strictEqual(cfg.fields.city, true);
    assert.strictEqual(cfg.labels.productName, 'Tarif turi');
  });

  test('maydon boshqa bo\'limga ko\'chadi va bo\'limlar almashadi (tarif — ismdan keyin)', () => {
    const L = dealFields.standart().layout;
    const client = ['contactName', 'productName', ...L.fields.client.filter(k => k !== 'contactName')];
    const details = L.fields.details.filter(k => k !== 'productName');
    const groups = [...groupKeys].reverse();
    const cfg = dealFields.yoz({ layout: { groups, fields: { ...L.fields, client, details } } });
    assert.deepStrictEqual(cfg.layout.groups, groups);
    assert.deepStrictEqual(cfg.layout.fields.client.slice(0, 2), ['contactName', 'productName']);
    assert.ok(!cfg.layout.fields.details.includes('productName'));
    // Saqlab, qayta o'qilganda aynan o'sha tartib
    assert.deepStrictEqual(dealFields.oqi(JSON.stringify(cfg)).layout, cfg.layout);
  });

  test('ishonchsiz kirim: notanish kalit/bo\'lim tashlanadi, takror yo\'q, yetishmagani bo\'lim oxirida', () => {
    const cfg = dealFields.yoz({ layout: {
      groups: ['details', 'hacker', 'details', 'client'],
      fields: { client: ['contactName', 'productName', 'contactName', '__proto__', 'zzz', 42], details: ['amount'], hacker: ['email'] }
    } });
    const L = cfg.layout;
    assert.deepStrictEqual(L.groups, ['details', 'client', ...groupKeys.filter(g => g !== 'details' && g !== 'client')]);
    assert.ok(!('hacker' in L.fields));
    const keys = all(L);
    assert.strictEqual(new Set(keys).size, keys.length, 'har maydon bir marta');
    assert.deepStrictEqual([...keys].sort(), [...all(dealFields.standart().layout)].sort(), 'hech qaysi maydon yo\'qolmaydi');
    assert.deepStrictEqual(L.fields.client.slice(0, 2), ['contactName', 'productName'], 'foydalanuvchi qo\'ygan tartib birinchi');
    assert.strictEqual(L.fields.details[0], 'amount');
    assert.ok(L.fields.client.includes('email'), 'notanish bo\'limdagi maydon o\'z bo\'limiga qaytadi');
  });

  test('qo\'lda maydon: standart joyi "Izoh"dan oldin, ko\'chirilsa saqlanadi, o\'chirilsa tartibdan chiqadi', () => {
    const custom = [{ key: 'c_vin1234', label: 'VIN', type: 'text' }];
    const def = dealFields.yoz({ custom }).layout;
    const ex = def.fields.extra;
    assert.strictEqual(ex.indexOf('c_vin1234'), ex.indexOf('notes') - 1);
    const moved = dealFields.yoz({ custom, layout: { groups: def.groups, fields: { ...def.fields, client: ['c_vin1234', ...def.fields.client], extra: ex.filter(k => k !== 'c_vin1234') } } }).layout;
    assert.strictEqual(moved.fields.client[0], 'c_vin1234');
    const removed = dealFields.yoz({ custom: [], layout: moved }).layout;
    assert.ok(!all(removed).includes('c_vin1234'));
  });

  test('buzilgan tartib (massiv emas, null) — yiqilmaydi, standart', () => {
    for (const bad of [null, 'x', 5, { groups: 'client' }, { groups: [], fields: 'x' }]) {
      const L = dealFields.yoz({ layout: bad }).layout;
      assert.deepStrictEqual(all(L).sort(), all(dealFields.standart().layout).sort());
    }
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta forma tartibi testi yiqildi`);
}

if (require.main === module) {
  runDealFormLayoutTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDealFormLayoutTests;
