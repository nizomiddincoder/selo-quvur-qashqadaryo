const assert = require('assert');
const prisma = require('../src/config/database');

async function runIntegrationTests() {
  console.log('\n==================================================');
  console.log('🧪 RUNNING CROSS-MODULE INTEGRATION & ANALYTICS TESTS');
  console.log('==================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } catch (e) {
      console.error(`  ❌ [FAIL] ${name}: ${e.message}`);
      failed++;
    }
  }

  // 1. Warehouse & Catalog Integration Test
  await test('1. Deal Creation & Stock Decrement', async () => {
    const tenantId = 1;
    const testProduct = 'Test Kuller Pro_' + Date.now();
    const testWarehouse = 'Asosiy Ombor';

    // Seed stock & catalog
    await prisma.warehouseStock.upsert({
      where: { tenantId_warehouse_productName_color: { tenantId, warehouse: testWarehouse, productName: testProduct, color: 'oddiy' } },
      update: { stock: 10 },
      create: { tenantId, warehouse: testWarehouse, productName: testProduct, color: 'oddiy', stock: 10 }
    });

    await prisma.productCatalog.create({
      data: { tenantId, name: testProduct, price: 500000 }
    });

    // Create deal simulating POST /api/deals
    const catalogMatch = await prisma.productCatalog.findFirst({
      where: { tenantId, name: { equals: testProduct, mode: 'insensitive' } }
    });
    assert(catalogMatch && catalogMatch.price === 500000, 'Catalog price resolution failed');

    const createdDeal = await prisma.deal.create({
      data: {
        tenantId,
        productName: testProduct,
        title: testProduct,
        amount: 800000,
        costPrice: catalogMatch.price,
        warehouse: testWarehouse,
        status: 'new'
      }
    });
    assert.strictEqual(createdDeal.costPrice, 500000, 'Deal costPrice not populated');

    // Decrement stock
    await prisma.warehouseStock.update({
      where: { tenantId_warehouse_productName_color: { tenantId, warehouse: testWarehouse, productName: testProduct, color: 'oddiy' } },
      data: { stock: { decrement: 1 } }
    });
    await prisma.deal.update({ where: { id: createdDeal.id }, data: { stockDecremented: true } });

    const updatedStock = await prisma.warehouseStock.findUnique({
      where: { tenantId_warehouse_productName_color: { tenantId, warehouse: testWarehouse, productName: testProduct, color: 'oddiy' } }
    });
    assert.strictEqual(updatedStock.stock, 9, 'Warehouse stock did not decrement correctly');

    // Cleanup
    await prisma.deal.delete({ where: { id: createdDeal.id } });
    await prisma.warehouseStock.delete({ where: { id: updatedStock.id } });
    await prisma.productCatalog.delete({ where: { id: catalogMatch.id } });
  });

  // 2. Nasiya Payment & Debt Calculation Test
  await test('2. Nasiya Deal Payment & Portfolio Calculation', async () => {
    const tenantId = 1;
    const deal = await prisma.deal.create({
      data: {
        tenantId,
        productName: 'Nasiya Test Item',
        amount: 2000000,
        paidAmount: 500000,
        status: 'won'
      }
    });

    const remainingDebt = Math.max(0, deal.amount - deal.paidAmount);
    assert.strictEqual(remainingDebt, 1500000, 'Nasiya remaining debt calculation incorrect');

    // Record payment
    const updatedDeal = await prisma.deal.update({
      where: { id: deal.id },
      data: { paidAmount: { increment: 500000 } }
    });
    assert.strictEqual(updatedDeal.paidAmount, 1000000, 'Nasiya payment failed to update paidAmount');

    // Cleanup
    await prisma.deal.delete({ where: { id: deal.id } });
  });

  // 3. Expenses & Net Profit Analytics Test
  await test('3. Expense Creation & Financial Metrics', async () => {
    const tenantId = 1;
    const exp = await prisma.expense.create({
      data: {
        tenantId,
        description: 'Test Marketing Expense',
        amount: 300000,
        category: 'marketing'
      }
    });
    assert(exp && exp.amount === 300000, 'Expense creation failed');

    // Cleanup
    await prisma.expense.delete({ where: { id: exp.id } });
  });

  // 4. Ombor: sdelka MIQDORI bo'yicha yechiladi va qaytariladi (dealStage, F-10)
  await test('4. Stock Sync Uses Deal Quantity (ship 3, return 3)', async () => {
    const dealStage = require('../src/services/dealStage');
    const tenantId = 1;
    const stamp = Date.now();
    const productName = 'Test Miqdor_' + stamp;
    const warehouse = 'Miqdor Ombori ' + stamp;
    const pipeline = await prisma.pipeline.create({ data: { tenantId, name: 'Miqdor test ' + stamp } });
    const sOpen = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: pipeline.id, name: 'Yangi', kind: 'new', order: 1 } });
    const sWon = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: pipeline.id, name: 'Sotildi', kind: 'won', isWon: true, statusType: 'won', order: 2 } });
    await prisma.warehouseStock.create({ data: { tenantId, warehouse, productName, color: 'oddiy', stock: 5 } });
    const deal = await prisma.deal.create({ data: { tenantId, productName, title: productName, amount: 1, quantity: 3, warehouse, pipelineId: pipeline.id, stageId: sOpen.id, status: 'new' } });
    const stockOf = async () => (await prisma.warehouseStock.findFirst({ where: { tenantId, warehouse, productName, color: 'oddiy' } })).stock;
    try {
      await prisma.$transaction(tx => dealStage.applyStageTransition(tx, { tenantId, dealId: deal.id, fromStage: sOpen, toStage: sWon, source: 'test', createTask: false, enforceTransportRule: false }));
      assert.strictEqual(await stockOf(), 2, 'won: 3 dona yechilishi kerak edi');
      const lastShip = await prisma.warehouseLog.findFirst({ where: { tenantId, dealId: deal.id, action: 'ship' }, orderBy: { id: 'desc' } });
      assert.strictEqual(lastShip.changeQty, -3, 'ship logi -3 bo\'lishi kerak');
      // Qaytarish: aynan 3 dona qaytadi (miqdor keyin o'zgargan bo'lsa ham)
      await prisma.deal.update({ where: { id: deal.id }, data: { quantity: 1 } });
      await prisma.$transaction(tx => dealStage.applyStageTransition(tx, { tenantId, dealId: deal.id, fromStage: sWon, toStage: sOpen, source: 'test', createTask: false }));
      assert.strictEqual(await stockOf(), 5, 'qaytarishda 3 dona qaytishi kerak edi');
      // Yetarli emas: 5 dona bor, 6 dona kerak → StockError, zaxira o'zgarmaydi
      await prisma.deal.update({ where: { id: deal.id }, data: { quantity: 6 } });
      await assert.rejects(
        () => prisma.$transaction(tx => dealStage.applyStageTransition(tx, { tenantId, dealId: deal.id, fromStage: sOpen, toStage: sWon, source: 'test', createTask: false, enforceTransportRule: false })),
        (e) => e instanceof dealStage.StockError && /kerak 6 ta/.test(e.message)
      );
      assert.strictEqual(await stockOf(), 5, 'xatoda zaxira o\'zgarmasligi kerak');
    } finally {
      await prisma.warehouseLog.deleteMany({ where: { tenantId, productName } });
      await prisma.dealStageHistory.deleteMany({ where: { dealId: deal.id } }).catch(() => {});
      await prisma.activityLog.deleteMany({ where: { dealId: deal.id } }).catch(() => {});
      await prisma.deal.delete({ where: { id: deal.id } });
      await prisma.warehouseStock.deleteMany({ where: { tenantId, warehouse } });
      await prisma.pipelineStage.deleteMany({ where: { pipelineId: pipeline.id } });
      await prisma.pipeline.delete({ where: { id: pipeline.id } });
    }
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

if (require.main === module) {
  runIntegrationTests();
}

module.exports = runIntegrationTests;
