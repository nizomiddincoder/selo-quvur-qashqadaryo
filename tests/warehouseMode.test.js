/**
 * OMBOR REJIMI va INVENTARIZATSIYA testlari.
 *
 *  • rejim (config/warehouseConfig): preset → variant turi; variantsiz
 *    rejimda variant har doim 'oddiy';
 *  • variantlarni birlashtirish (services/warehouseVariants): jami qoldiq
 *    o'zgarmaydi, har ombor alohida, ochiq sdelkadagi variant tozalanadi;
 *  • variantsiz rejimda sotuv: sdelkada eski "qora" yozilgan bo'lsa ham
 *    zaxira 'oddiy' qatoridan yechiladi (services/dealStage);
 *  • inventarizatsiya (services/stockCount): ochish (katalogdagi qatorsiz
 *    mahsulot ham), saqlash, qo'llash (qo'llash paytidagi qoldiq bilan),
 *    ikki marta qo'llab bo'lmaydi, qo'llanganini o'zgartirib/o'chirib bo'lmaydi.
 * Alohida vaqtinchalik tenant ichida ishlaydi va oxirida tozalaydi.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const whConfig = require('../src/config/warehouseConfig');
const wv = require('../src/services/warehouseVariants');
const stockCount = require('../src/services/stockCount');
const dealStage = require('../src/services/dealStage');

const ALL = prisma.ALL_PERIODS;

async function runWarehouseModeTests() {
  console.log('\n==================================================');
  console.log('📦 OMBOR REJIMI VA INVENTARIZATSIYA TESTLARI');
  console.log('==================================================\n');
  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const tenant = await prisma.tenant.create({ data: { name: 'WH test ' + stamp, slug: 'wh-test-' + stamp } });
  const tenantId = tenant.id;
  const setCfg = (cfg) => prisma.companySettings.upsert({ where: { tenantId }, update: { warehouseConfig: JSON.stringify(cfg) }, create: { tenantId, warehouseConfig: JSON.stringify(cfg) } });
  const stockOf = async (warehouse, productName) => (await prisma.warehouseStock.findMany({ where: { tenantId, warehouse, productName }, orderBy: { color: 'asc' } }))
    .map(r => r.color + ':' + r.stock).join(',');

  try {
    await prisma.warehouse.createMany({ data: [{ tenantId, name: 'A', order: 0 }, { tenantId, name: 'B', order: 1 }] });

    await test('rejim: preset → variant turi, variantsizda har doim "oddiy"', async () => {
      const m = whConfig.oqi({ preset: 'model', variantEnabled: true, variantLabel: 'Model' });
      assert.strictEqual(m.variantKind, 'model');
      const u = whConfig.oqi({ preset: 'umumiy', variantEnabled: false });
      assert.strictEqual(u.variantKind, 'none');
      assert.strictEqual(whConfig.variantOf(u, 'qora'), 'oddiy');
      assert.strictEqual(whConfig.variantOf(m, '  Samsung  '), 'Samsung');
      assert.strictEqual(whConfig.variantOf(m, ''), 'oddiy');
      // eski sozlama (variantKind yo'q): "Rang" → color, boshqa nom → custom
      assert.strictEqual(whConfig.oqi({ variantLabel: 'Rang' }).variantKind, 'color');
      assert.strictEqual(whConfig.oqi({ variantLabel: 'Hajm', preset: 'xyz' }).variantKind, 'custom');
      assert.strictEqual(whConfig.oqi('{buzilgan').variantLabel, 'Rang');
    });

    await test('birlashtirish: jami o\'zgarmaydi, har ombor alohida, sdelka varianti tozalanadi', async () => {
      await prisma.warehouseStock.createMany({ data: [
        { tenantId, warehouse: 'A', productName: 'Ko\'ylak', color: 'qora', stock: 3 },
        { tenantId, warehouse: 'A', productName: 'Ko\'ylak', color: 'oq', stock: 2 },
        { tenantId, warehouse: 'A', productName: 'Ko\'ylak', color: 'oddiy', stock: 1 },
        { tenantId, warehouse: 'B', productName: 'Ko\'ylak', color: 'qora', stock: 4 }
      ] });
      const deal = await prisma.deal.create({ data: { tenantId, productName: 'Ko\'ylak', title: 'Ko\'ylak', warehouse: 'A', productColor: 'qora' } });
      const sum = await wv.summary(tenantId);
      assert.strictEqual(sum.rowCount, 3);
      assert.strictEqual(sum.productCount, 1);
      const out = await prisma.$transaction(tx => wv.mergeVariants(tx, tenantId, 'Test'));
      assert.strictEqual(out.merged, 3);
      assert.strictEqual(await stockOf('A', 'Ko\'ylak'), 'oddiy:6');
      assert.strictEqual(await stockOf('B', 'Ko\'ylak'), 'oddiy:4');
      const d = await prisma.deal.findFirst({ where: { id: deal.id, ...ALL } });
      assert.strictEqual(d.productColor, 'oddiy');
      const logs = await prisma.warehouseLog.count({ where: { tenantId, action: 'adjust' } });
      assert.strictEqual(logs, 2, 'har mahsulot × ombor uchun bitta yozuv');
    });

    await test('variantsiz rejim: sotuvda eski variant e\'tiborsiz — "oddiy" dan yechiladi', async () => {
      await setCfg({ preset: 'umumiy', variantEnabled: false });
      const deal = await prisma.deal.create({ data: { tenantId, productName: 'Ko\'ylak', title: 'Ko\'ylak', warehouse: 'A', productColor: 'yashil', quantity: 2 } });
      const won = { id: -1, isWon: true, statusType: 'won' };
      const r = await prisma.$transaction(tx => dealStage.syncStockWithStage(tx, deal, won, { tenantId, userName: 'Test' }));
      assert.strictEqual(r.changed, true);
      assert.strictEqual(await stockOf('A', 'Ko\'ylak'), 'oddiy:4');
      // qaytarish ham "oddiy" ga
      const back = await prisma.deal.findFirst({ where: { id: deal.id, ...ALL } });
      const lost = { id: -2, isLost: true, statusType: 'lost' };
      await prisma.$transaction(tx => dealStage.syncStockWithStage(tx, back, lost, { tenantId, userName: 'Test' }));
      assert.strictEqual(await stockOf('A', 'Ko\'ylak'), 'oddiy:6');
    });

    let countId = null;
    await test('inventarizatsiya: ochish — ombor qatorlari + katalogdagi qatorsiz mahsulot', async () => {
      await prisma.productCatalog.create({ data: { tenantId, name: 'Shim', price: 1000 } });
      const c = await stockCount.create({ tenantId, warehouse: 'A', notes: 'oy oxiri', user: { id: null, fullName: 'Test' } });
      countId = c.id;
      const items = c.items.map(i => i.productName + '|' + i.color + '|' + i.expected + '|' + i.actual);
      assert.deepStrictEqual(items, ['Ko\'ylak|oddiy|6|null', 'Shim|oddiy|0|null']);
      await assert.rejects(() => stockCount.create({ tenantId, warehouse: 'A' }), /ochiq inventarizatsiya bor/);
      await assert.rejects(() => stockCount.create({ tenantId, warehouse: 'Yo\'q' }), /Bunday ombor/);
    });

    await test('inventarizatsiya: saqlash — "hisobda" mijozdan olinmaydi, noto\'g\'ri son rad etiladi', async () => {
      const saved = await stockCount.save({ tenantId, id: countId, items: [
        { productName: 'Ko\'ylak', color: 'oddiy', actual: 5, expected: 999 },
        { productName: 'Shim', color: 'oddiy', actual: 2 },
        { productName: 'Kepka', color: 'oddiy', actual: 1 }   // tokchada topilgan yangi tovar
      ] });
      assert.strictEqual(saved.items.find(i => i.productName === 'Ko\'ylak').expected, 6);
      assert.strictEqual(saved.items.find(i => i.productName === 'Kepka').added, true);
      assert.strictEqual(saved.shortage, 1);
      assert.strictEqual(saved.surplus, 3);
      await assert.rejects(() => stockCount.save({ tenantId, id: countId, items: [{ productName: 'Shim', actual: -1 }] }), /noto'g'ri/);
      await assert.rejects(() => stockCount.save({ tenantId, id: countId, items: [{ productName: 'Shim', actual: 1.5 }] }), /noto'g'ri/);
    });

    await test('inventarizatsiya: qo\'llash — qo\'llash paytidagi qoldiq bilan, tarixga yoziladi', async () => {
      // Sanoq davomida sotuv bo'ldi: Ko'ylak 6 → 5 (sanalgan 5 — farq 0 bo'lishi kerak)
      await prisma.warehouseStock.update({ where: { tenantId_warehouse_productName_color: { tenantId, warehouse: 'A', productName: 'Ko\'ylak', color: 'oddiy' } }, data: { stock: 5 } });
      const out = await stockCount.apply({ tenantId, id: countId, user: { fullName: 'Test' } });
      assert.strictEqual(out.count.status, 'applied');
      assert.strictEqual(out.changed, 2, 'faqat Shim va Kepka o\'zgardi');
      assert.strictEqual(await stockOf('A', 'Ko\'ylak'), 'oddiy:5');
      assert.strictEqual(await stockOf('A', 'Shim'), 'oddiy:2');
      assert.strictEqual(await stockOf('A', 'Kepka'), 'oddiy:1');
      const logs = await prisma.warehouseLog.findMany({ where: { tenantId, action: 'inventory' } });
      assert.strictEqual(logs.length, 2);
      assert.ok(logs.every(l => /Inventarizatsiya #\d+/.test(l.notes)));
    });

    await test('inventarizatsiya: qo\'llanganini qayta qo\'llash / o\'zgartirish / o\'chirish mumkin emas', async () => {
      await assert.rejects(() => stockCount.apply({ tenantId, id: countId, user: {} }), /allaqachon/);
      await assert.rejects(() => stockCount.save({ tenantId, id: countId, items: [] }), /o'zgartirib bo'lmaydi/);
      await assert.rejects(() => stockCount.remove(tenantId, countId), /o'chirib bo'lmaydi/);
      const list = await stockCount.list(tenantId);
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0].status, 'applied');
    });

    await test('inventarizatsiya: boshqa tenant hujjatini ko\'ra olmaydi', async () => {
      await assert.rejects(() => stockCount.get(tenantId + 100000, countId), /topilmadi/);
    });
  } finally {
    await prisma.stockCount.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.warehouseLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.warehouseStock.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.warehouse.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.productCatalog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.deal.deleteMany({ where: { tenantId, ...ALL } }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta ombor testi yiqildi`);
}

module.exports = runWarehouseModeTests;

if (require.main === module) {
  runWarehouseModeTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
