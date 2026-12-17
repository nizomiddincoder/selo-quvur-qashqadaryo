const prisma = require('../src/config/database');

async function seedCleanNasiyaData() {
  console.log('🧹 Cleaning and seeding fresh Nasiya & Debtors data for Tenant 1...\n');
  const tenantId = 1;

  // 1. Get or create Nasiya stage
  let nasiyaStage = await prisma.pipelineStage.findFirst({
    where: { tenantId, name: { contains: 'Nasiya', mode: 'insensitive' } }
  });

  if (!nasiyaStage) {
    let pipeline = await prisma.pipeline.findFirst({ where: { tenantId, isDefault: true } });
    if (!pipeline) pipeline = await prisma.pipeline.findFirst({ where: { tenantId } });
    if (!pipeline) {
      pipeline = await prisma.pipeline.create({
        data: { tenantId, name: 'Asosiy voronka', isDefault: true }
      });
    }
    nasiyaStage = await prisma.pipelineStage.create({
      data: {
        tenantId,
        pipelineId: pipeline.id,
        name: 'Nasiya',
        color: '#8B5CF6',
        isWon: true,
        statusType: 'won'
      }
    });
  }

  // 2. Clear existing test Nasiya deals & client debts safely
  const oldNasiyaDeals = await prisma.deal.findMany({
    where: { tenantId, stageId: nasiyaStage.id }
  });
  const oldDealIds = oldNasiyaDeals.map(d => d.id);

  if (oldDealIds.length > 0) {
    await prisma.installment.deleteMany({ where: { dealId: { in: oldDealIds } } });
    await prisma.task.deleteMany({ where: { dealId: { in: oldDealIds } } });
    await prisma.activityLog.deleteMany({ where: { dealId: { in: oldDealIds } } });
    await prisma.deal.deleteMany({ where: { id: { in: oldDealIds } } });
  }

  // Reset debt field on client table
  await prisma.client.updateMany({
    where: { tenantId },
    data: { debt: 0, debtNotes: null, debtDate: null }
  });

  // 3. Create Clean Clients & Nasiya Deals
  // Client 1: Rustam Aliyev
  let client1 = await prisma.client.findFirst({ where: { tenantId, phone: '+998901234567' } });
  if (!client1) {
    client1 = await prisma.client.create({
      data: { tenantId, name: 'Rustam Aliyev', phone: '+998901234567', city: 'Namangan' }
    });
  }
  const deal1 = await prisma.deal.create({
    data: {
      tenantId,
      productName: 'Konditsioner Inverter 12',
      title: 'Konditsioner Inverter 12',
      amount: 3500000,
      paidAmount: 1500000,
      status: 'won',
      clientId: client1.id,
      stageId: nasiyaStage.id,
      pipelineId: nasiyaStage.pipelineId
    }
  });
  const now = new Date();
  await prisma.installment.createMany({
    data: [
      { tenantId, dealId: deal1.id, dueDate: now, amount: 1500000, paid: true, productName: deal1.productName, month: 'Boshlang\'ich', notes: 'Boshlang\'ich to\'lov (To\'langan)' },
      { tenantId, dealId: deal1.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 1, 15), amount: 1000000, paid: false, productName: deal1.productName, month: 'Keyingi oy', notes: '2-oylik to\'lov' },
      { tenantId, dealId: deal1.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 2, 15), amount: 1000000, paid: false, productName: deal1.productName, month: 'Kelasi oy', notes: '3-oylik to\'lov' }
    ]
  });

  // Client 2: Gulbahor Karimova
  let client2 = await prisma.client.findFirst({ where: { tenantId, phone: '+998947776655' } });
  if (!client2) {
    client2 = await prisma.client.create({
      data: { tenantId, name: 'Gulbahor Karimova', phone: '+998947776655', city: 'Samarqand' }
    });
  }
  const deal2 = await prisma.deal.create({
    data: {
      tenantId,
      productName: 'Massajor 6-Funksiyalik Pro',
      title: 'Massajor 6-Funksiyalik Pro',
      amount: 2400000,
      paidAmount: 600000,
      status: 'won',
      clientId: client2.id,
      stageId: nasiyaStage.id,
      pipelineId: nasiyaStage.pipelineId
    }
  });
  await prisma.installment.createMany({
    data: [
      { tenantId, dealId: deal2.id, dueDate: now, amount: 600000, paid: true, productName: deal2.productName, month: 'Boshlang\'ich', notes: 'Boshlang\'ich to\'lov (To\'langan)' },
      { tenantId, dealId: deal2.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 1, 15), amount: 900000, paid: false, productName: deal2.productName, month: 'Keyingi oy', notes: '2-oylik to\'lov' },
      { tenantId, dealId: deal2.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 2, 15), amount: 900000, paid: false, productName: deal2.productName, month: 'Kelasi oy', notes: '3-oylik to\'lov' }
    ]
  });

  // Client 3: Jasur Tursunov
  let client3 = await prisma.client.findFirst({ where: { tenantId, phone: '+998935551122' } });
  if (!client3) {
    client3 = await prisma.client.create({
      data: { tenantId, name: 'Jasur Tursunov', phone: '+998935551122', city: 'Toshkent' }
    });
  }
  const deal3 = await prisma.deal.create({
    data: {
      tenantId,
      productName: 'Smart TV Samsung 55',
      title: 'Smart TV Samsung 55',
      amount: 4000000,
      paidAmount: 1600000,
      status: 'won',
      clientId: client3.id,
      stageId: nasiyaStage.id,
      pipelineId: nasiyaStage.pipelineId
    }
  });
  await prisma.installment.createMany({
    data: [
      { tenantId, dealId: deal3.id, dueDate: now, amount: 1600000, paid: true, productName: deal3.productName, month: 'Boshlang\'ich', notes: 'Boshlang\'ich to\'lov (To\'langan)' },
      { tenantId, dealId: deal3.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 1, 15), amount: 800000, paid: false, productName: deal3.productName, month: 'Keyingi oy', notes: '2-oylik to\'lov' },
      { tenantId, dealId: deal3.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 2, 15), amount: 800000, paid: false, productName: deal3.productName, month: '3-oylik to\'lov' },
      { tenantId, dealId: deal3.id, dueDate: new Date(now.getFullYear(), now.getMonth() + 3, 15), amount: 800000, paid: false, productName: deal3.productName, month: '4-oylik to\'lov' }
    ]
  });

  // Client 4: Dilshodbek Ergash (Standalone Client Debt)
  let client4 = await prisma.client.findFirst({ where: { tenantId, phone: '+998918889900' } });
  if (!client4) {
    client4 = await prisma.client.create({
      data: { tenantId, name: 'Dilshodbek Ergash', phone: '+998918889900', city: 'Farg\'ona', debt: 1200000, debtNotes: 'Xizmat haqi qarzdorligi', debtDate: now }
    });
  } else {
    await prisma.client.update({
      where: { id: client4.id },
      data: { debt: 1200000, debtNotes: 'Xizmat haqi qarzdorligi', debtDate: now }
    });
  }

  console.log('✅ Clean Nasiya and Debtors data successfully seeded!');
  console.log('----------------------------------------------------');
  console.log('Nasiya Portfolio Total: 9,900,000 UZS');
  console.log('Nasiya Total Paid:       3,700,000 UZS');
  console.log('Nasiya Remaining Debt:   6,200,000 UZS');
  console.log('Standalone Client Debt:  1,200,000 UZS');
  console.log('JAMI QARZDORLIK:         7,400,000 UZS');
  console.log('----------------------------------------------------\n');
}

if (require.main === module) {
  seedCleanNasiyaData().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
}

module.exports = seedCleanNasiyaData;
