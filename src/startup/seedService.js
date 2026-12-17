/**
 * Selo CRM — Avtomatik Biznes Ma'lumotlarini To'ldirish Servisi (Seed Service)
 * Server yuklanganda (yoki node seed-data.js ishga tushganda) bazani 100% to'ldiradi.
 */
const bcrypt = require('bcryptjs');
const prisma = require('../config/database');

async function seedFullBusinessData(dbClient) {
  const db = dbClient || prisma;
  console.log('🌱 [SeedService] 120 ta to\'liq bog\'langan real biznes ma\'lumotlarini kiritish boshlandi...');

  // 1. Admin va menejerlarni olish/yaratish
  let admin = await db.user.findFirst({ where: { role: 'admin', tenantId: 1 } });
  if (!admin) {
    const hashed = await bcrypt.hash('admin123', 12);
    admin = await db.user.create({
      data: {
        tenantId: 1,
        fullName: 'Ibrohim Azamov',
        email: 'admin@selo.uz',
        password: hashed,
        role: 'admin',
        isPlatformOwner: true
      }
    });
  }

  let sardor = await db.user.findFirst({ where: { email: 'sardor.demo@selo.uz' } });
  let dilnoza = await db.user.findFirst({ where: { email: 'dilnoza.demo@selo.uz' } });

  if (!sardor) {
    sardor = await db.user.create({
      data: {
        tenantId: 1,
        fullName: 'Sardor Aliyev',
        email: 'sardor.demo@selo.uz',
        password: admin.password,
        role: 'manager'
      }
    });
  }

  if (!dilnoza) {
    dilnoza = await db.user.create({
      data: {
        tenantId: 1,
        fullName: 'Dilnoza Karimova',
        email: 'dilnoza.demo@selo.uz',
        password: admin.password,
        role: 'manager'
      }
    });
  }

  const managers = [admin, sardor, dilnoza];

  // 2. Voronkalar va Bosqichlar (Pipeline & Stages) - Eskilarini tozalab 5 ta toza ustun yaratamiz
  await db.instagramMessage.deleteMany({ where: { tenantId: 1 } });
  await db.telegramMessage.deleteMany({ where: { tenantId: 1 } });
  await db.pipelineStage.deleteMany({ where: { tenantId: 1 } });
  await db.pipeline.deleteMany({ where: { tenantId: 1 } });

  const mainPipeline = await db.pipeline.create({
    data: { tenantId: 1, name: 'Asosiy Savdo Voronkasi', isDefault: true, color: '#2563EB', order: 1 }
  });

  const stageDefinitions = [
    { name: 'Yangi Leadlar',      color: '#38BDF8', order: 1, statusType: 'new',         isWon: false, isLost: false },
    { name: 'Muzokara / Taklif',  color: '#F59E0B', order: 2, statusType: 'in_progress', isWon: false, isLost: false },
    { name: '100% Zakaz',         color: '#10B981', order: 3, statusType: 'won',         isWon: true,  isLost: false },
    { name: 'Selo-Nasiya',        color: '#8B5CF6', order: 4, statusType: 'won',         isWon: true,  isLost: false },
    { name: 'Otkaz / Rad',        color: '#EF4444', order: 5, statusType: 'lost',        isWon: false, isLost: true }
  ];

  const stages = [];
  for (const sd of stageDefinitions) {
    const st = await db.pipelineStage.create({
      data: { tenantId: 1, pipelineId: mainPipeline.id, ...sd }
    });
    stages.push(st);
  }

  const [stYangi, stMuzokara, stWon, stSeloNasiya, stLost] = stages;

  // 3. Mahsulotlar (ProductCatalog)
  const products = [
    { name: 'Konditsioner Hofmann 12', price: 4200000, cost: 2600000 },
    { name: 'Muzlatgich Artel 350L',   price: 5600000, cost: 3500000 },
    { name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 2950000 },
    { name: 'Smart TV Samsung 43"',    price: 3900000, cost: 2400000 },
    { name: 'Gaz plita Artel Grand',   price: 2800000, cost: 1700000 },
    { name: '6-funksiyalik massajor',  price: 1800000, cost: 1000000 },
    { name: 'Oyoq massajor',           price: 1400000, cost: 800000 }
  ];

  for (const p of products) {
    const existingP = await db.productCatalog.findFirst({ where: { tenantId: 1, name: p.name } });
    if (!existingP) {
      await db.productCatalog.create({
        data: {
          tenantId: 1,
          name: p.name,
          price: p.price,
          notes: `Tannarx: ${p.cost.toLocaleString('uz-UZ')} so'm | Kafolat: 1 yil`
        }
      });
    }
  }

  // 4. Ombor qoldig'i (WarehouseStock)
  const warehouses = ['Toshkent ombori', 'Qo\'qon ombori'];
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    await db.warehouseStock.upsert({
      where: {
        tenantId_warehouse_productName_color: {
          tenantId: 1,
          warehouse: warehouses[0],
          productName: p.name,
          color: 'oddiy'
        }
      },
      update: { stock: [14, 10, 16, 8, 12, 25, 20][i] },
      create: { tenantId: 1, warehouse: warehouses[0], productName: p.name, color: 'oddiy', stock: [14, 10, 16, 8, 12, 25, 20][i] }
    });

    await db.warehouseStock.upsert({
      where: {
        tenantId_warehouse_productName_color: {
          tenantId: 1,
          warehouse: warehouses[1],
          productName: p.name,
          color: 'oddiy'
        }
      },
      update: { stock: [5, 4, 3, 4, 6, 10, 8][i] },
      create: { tenantId: 1, warehouse: warehouses[1], productName: p.name, color: 'oddiy', stock: [5, 4, 3, 4, 6, 10, 8][i] }
    });
  }

  // 5. MIJOZLAR (CLIENTS) — Aynan 6 ta qarzdor mijoz = JAMI 5 700 000 UZS
  const rawClients = [
    { name: 'Gulbahor Karimova',  phone: '+998947776655', city: 'Samarqand', debt: 1500000, debtNotes: 'Muzlatgich qoldiq to\'lovi (Klient qo\'lida)' },
    { name: 'Rustam Aliyev',      phone: '+998955556677', city: 'Namangan',  debt: 1200000, debtNotes: 'Konditsioner 2-oy to\'lovi (Klient qo\'lida)' },
    { name: 'Umid Vohidov',       phone: '+998957776655', city: 'Toshkent',  debt: 1000000, debtNotes: 'Kir yuvish mashinasi qarzi (Klient qo\'lida)' },
    { name: 'Sanjar Bekmurodov',  phone: '+998989998877', city: 'Andijon',   debt: 900000,  debtNotes: 'Gaz plita qoldiq to\'lovi (Klient qo\'lida)' },
    { name: 'Shavkat Normatov',   phone: '+998935554433', city: 'Xorazm',    debt: 600000,  debtNotes: 'Smart TV qoldig\'i (Klient qo\'lida)' },
    { name: 'Feruza Tojiyeva',    phone: '+998915554422', city: 'Toshkent',  debt: 500000,  debtNotes: 'Massajor nasiya qoldig\'i (Klient qo\'lida)' },
    { name: 'Shahlo Rahimova',    phone: '+998944445566', city: 'Andijon',   debt: 0 },
    { name: 'Zuhra Ergasheva',    phone: '+998977778899', city: 'Buxoro',    debt: 0 },
    { name: 'Otabek Sodiqov',     phone: '+998988889900', city: 'Qarshi',    debt: 0 },
    { name: 'Malika Yo\'ldosheva', phone: '+998991110022', city: 'Toshkent',  debt: 0 },
    { name: 'Bobur Mirzayev',     phone: '+998903332211', city: 'Nukus',     debt: 0 },
    { name: 'Gulnoza Ahmedova',   phone: '+998914443322', city: 'Jizzax',    debt: 0 },
    { name: 'Nilufar Saidova',    phone: '+998946665544', city: 'Navoiy',    debt: 0 },
    { name: 'Dilorom Ismoilova',  phone: '+998978887766', city: 'Samarqand', debt: 0 },
    { name: 'Zilola Xolmatova',   phone: '+998992221100', city: 'Farg\'ona', debt: 0 },
    { name: 'Alisher Tursunov',   phone: '+998904443311', city: 'Namangan',  debt: 0 },
    { name: 'Murod Olimov',       phone: '+998936665544', city: 'Toshkent',  debt: 0 },
    { name: 'Javohir Ergashev',   phone: '+998958887766', city: 'Buxoro',    debt: 0 },
    { name: 'Shahzodbek Rahimov', phone: '+998979998877', city: 'Namangan',  debt: 0 },
    { name: 'Nargiza Yusupova',   phone: '+998981119988', city: 'Farg\'ona', debt: 0 },
    { name: 'Davron Rustamov',    phone: '+998993338877', city: 'Andijon',   debt: 0 }
  ];

  const clients = [];
  for (const c of rawClients) {
    let cl = await db.client.findFirst({ where: { phone: c.phone, tenantId: 1 } });
    if (!cl) {
      cl = await db.client.create({
        data: {
          tenantId: 1,
          name: c.name,
          phone: c.phone,
          city: c.city,
          debt: c.debt,
          debtDate: c.debt > 0 ? new Date(2026, 8, 1, 12, 0) : null,
          debtNotes: c.debtNotes || null,
          ownerId: admin.id
        }
      });
    } else {
      cl = await db.client.update({
        where: { id: cl.id },
        data: { debt: c.debt, debtNotes: c.debtNotes, city: c.city }
      });
    }
    clients.push(cl);
  }

  // 6. JAMI 120 TA BOG'LANGAN SDELKALAR (DEALS)
  const channelPlan = [
    { channel: 'target',    total: 35, won: 11, open: 15, lost: 9 },
    { channel: 'instagram', total: 30, won: 9,  open: 14, lost: 7 },
    { channel: 'telegram',  total: 25, won: 8,  open: 11, lost: 6 },
    { channel: 'phone',     total: 18, won: 5,  open: 8,  lost: 5 },
    { channel: 'office',    total: 12, won: 3,  open: 6,  lost: 3 }
  ];

  // 100% Matematik va Kanal Kesimida Aniq Mos Tushadigan 36 ta Zakaz = JAMI 122 300 000 UZS
  // Nasiya uchun aynan 4 ta sdelka = JAMI 6 500 000 UZS
  const channelSpecificWon = [
    // 1. Target (11 ta zakaz = 40 600 000 UZS) — 1 ta Nasiya (2 500 000)
    { channel: 'target', name: 'Muzlatgich Artel 350L', price: 5600000, cost: 4100000 },
    { channel: 'target', name: 'Muzlatgich Artel 350L', price: 5600000, cost: 4100000 },
    { channel: 'target', name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 3600000 },
    { channel: 'target', name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 3600000 },
    { channel: 'target', name: 'Konditsioner Hofmann 12', price: 4200000, cost: 3200000 },
    { channel: 'target', name: 'Smart TV Samsung 43"', price: 3900000, cost: 2900000 },
    { channel: 'target', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'target', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'target', name: 'Massajor 6-funksiyalik', price: 2500000, cost: 1100000, isNasiya: true }, // Nasiya 1
    { channel: 'target', name: 'Oyoq massajori Smart', price: 1400000, cost: 850000 },
    { channel: 'target', name: 'Oyoq massajori Smart', price: 1400000, cost: 850000 },

    // 2. Instagram (9 ta zakaz = 29 700 000 UZS) — 2 ta Nasiya (1 800 000 + 1 400 000 = 3 200 000)
    { channel: 'instagram', name: 'Muzlatgich Artel 350L', price: 5600000, cost: 4100000 },
    { channel: 'instagram', name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 3600000 },
    { channel: 'instagram', name: 'Konditsioner Hofmann 12', price: 4200000, cost: 3200000 },
    { channel: 'instagram', name: 'Smart TV Samsung 43"', price: 3900000, cost: 2900000 },
    { channel: 'instagram', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'instagram', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'instagram', name: 'Massajor 6-funksiyalik', price: 1800000, cost: 1100000, isNasiya: true }, // Nasiya 2
    { channel: 'instagram', name: 'Massajor 6-funksiyalik', price: 1600000, cost: 1100000 },
    { channel: 'instagram', name: 'Oyoq massajori Smart', price: 1400000, cost: 850000, isNasiya: true }, // Nasiya 3

    // 3. Telegram (8 ta zakaz = 27 300 000 UZS) — 1 ta Nasiya (800 000)
    { channel: 'telegram', name: 'Muzlatgich Artel 350L', price: 5600000, cost: 4100000 },
    { channel: 'telegram', name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 3600000 },
    { channel: 'telegram', name: 'Konditsioner Hofmann 12', price: 4200000, cost: 3200000 },
    { channel: 'telegram', name: 'Smart TV Samsung 43"', price: 3900000, cost: 2900000 },
    { channel: 'telegram', name: 'Gaz plita Artel Grand', price: 3400000, cost: 2400000 },
    { channel: 'telegram', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'telegram', name: 'Oyoq massajori Smart', price: 1400000, cost: 850000 },
    { channel: 'telegram', name: 'Massajor mini', price: 800000, cost: 500000, isNasiya: true }, // Nasiya 4 (Jami Nasiya: 2.5 + 1.8 + 1.4 + 0.8 = 6.5M)

    // 4. Telefon (5 ta zakaz = 16 100 000 UZS)
    { channel: 'phone', name: 'Kir yuvish mashinasi LG 7kg', price: 4800000, cost: 3600000 },
    { channel: 'phone', name: 'Konditsioner Hofmann 12', price: 4200000, cost: 3200000 },
    { channel: 'phone', name: 'Smart TV Samsung 43"', price: 3900000, cost: 2900000 },
    { channel: 'phone', name: 'Massajor 6-funksiyalik', price: 1800000, cost: 1100000 },
    { channel: 'phone', name: 'Oyoq massajori Smart', price: 1400000, cost: 850000 },

    // 5. Ofis (3 ta zakaz = 8 600 000 UZS)
    { channel: 'office', name: 'Smart TV Samsung 43"', price: 3900000, cost: 2900000 },
    { channel: 'office', name: 'Gaz plita Artel Grand', price: 3200000, cost: 2300000 },
    { channel: 'office', name: 'Massajor 6-funksiyalik', price: 1500000, cost: 1100000 }
  ];

  const otkazSabablari = [
    'Narx qimmat keldi',
    'Boshqa do\'kondan sotib oldi',
    'Hozircha xaridni kechiktirdi',
    'Telefon ko\'tarmadi (3 marta)',
    'Faqat narx surishtirdi',
    'Viloyatga yetkazib berish muddati to\'g\'ri kelmadi'
  ];

  let dealIndex = 0;
  let wonDealIndex = 0;
  const allCreatedDeals = [];
  const nasiyaDealsList = [];

  for (const ch of channelPlan) {
    const chWonItems = channelSpecificWon.filter(item => item.channel === ch.channel);

    // 1. WON (Yutilgan) sdelkalar
    for (let i = 0; i < chWonItems.length; i++) {
      dealIndex++;
      const cl = clients[dealIndex % clients.length];
      const prod = chWonItems[i];
      wonDealIndex++;
      const mgr = managers[(dealIndex % (managers.length - 1)) + 1] || sardor;
      
      const isNasiya = Boolean(prod.isNasiya);
      let stage = stWon;
      let downPayment = prod.price;
      let paid = prod.price;

      if (isNasiya) {
        stage = stSeloNasiya;
        downPayment = Math.round(prod.price * 0.4); // 40% boshlang'ich
        paid = downPayment;
      }

      // 1-sentabrdan 17-sentabrgacha tabiiy taqsimlash
      const day = 1 + (wonDealIndex % 17);
      const hour = 9 + (dealIndex % 9);
      const min = (dealIndex * 13) % 60;
      const when = new Date(2026, 8, day, hour, min);

      const d = await db.deal.create({
        data: {
          tenantId: 1,
          title: `${prod.name} — ${cl.name}`,
          productName: prod.name,
          amount: prod.price,
          paidAmount: paid,
          costPrice: prod.cost,
          status: 'won',
          source: ch.channel,
          clientId: cl.id,
          stageId: stage.id,
          pipelineId: mainPipeline.id,
          managerId: mgr.id,
          ownerId: mgr.id,
          createdAt: when,
          updatedAt: when
        }
      });
      allCreatedDeals.push(d);

      if (isNasiya) {
        nasiyaDealsList.push({ deal: d, downPayment, day });
      }
    }

    // 2. OPEN (Jarayonda) sdelkalar
    for (let i = 0; i < ch.open; i++) {
      dealIndex++;
      const cl = clients[dealIndex % clients.length];
      const prod = products[dealIndex % products.length];
      const mgr = managers[(dealIndex % (managers.length - 1)) + 1] || dilnoza;
      const openStage = (i % 2 === 0) ? stYangi : stMuzokara;

      const day = 1 + ((dealIndex * 7) % 17);
      const hour = 9 + (dealIndex % 9);
      const min = (dealIndex * 17) % 60;
      const when = new Date(2026, 8, day, hour, min);

      const d = await db.deal.create({
        data: {
          tenantId: 1,
          title: `${prod.name} — ${cl.name} (So'rov)`,
          productName: prod.name,
          amount: prod.price,
          paidAmount: 0,
          costPrice: prod.cost,
          status: 'open',
          source: ch.channel,
          clientId: cl.id,
          stageId: openStage.id,
          pipelineId: mainPipeline.id,
          managerId: mgr.id,
          ownerId: mgr.id,
          createdAt: when,
          updatedAt: when
        }
      });
      allCreatedDeals.push(d);
    }

    // 3. LOST (Otkaz) sdelkalar
    for (let i = 0; i < ch.lost; i++) {
      dealIndex++;
      const cl = clients[dealIndex % clients.length];
      const prod = products[dealIndex % products.length];
      const mgr = managers[(dealIndex % (managers.length - 1)) + 1] || sardor;
      const reason = otkazSabablari[dealIndex % otkazSabablari.length];

      const day = 1 + ((dealIndex * 3) % 17);
      const hour = 10 + (dealIndex % 8);
      const min = (dealIndex * 19) % 60;
      const when = new Date(2026, 8, day, hour, min);

      const d = await db.deal.create({
        data: {
          tenantId: 1,
          title: `${prod.name} — ${cl.name} (Rad)`,
          productName: prod.name,
          amount: prod.price,
          paidAmount: 0,
          costPrice: prod.cost,
          status: 'lost',
          source: ch.channel,
          notes: reason,
          clientId: cl.id,
          stageId: stLost.id,
          pipelineId: mainPipeline.id,
          managerId: mgr.id,
          ownerId: mgr.id,
          createdAt: when,
          updatedAt: when
        }
      });
      allCreatedDeals.push(d);
    }
  }

  // 7. Nasiya To'lov Jadvallari (Installment)
  const monthNames = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  for (const item of nasiyaDealsList) {
    const { deal, downPayment, day } = item;
    const remaining = deal.amount - downPayment;
    const monthsCount = 3;
    const monthlyAmt = Math.round(remaining / (monthsCount - 1));

    const now = new Date(2026, 8, day || 1);
    await db.installment.create({
      data: {
        tenantId: 1,
        dealId: deal.id,
        dueDate: now,
        amount: downPayment,
        paid: true,
        productName: deal.productName,
        month: monthNames[now.getMonth()],
        notes: '1-chi To\'lov (Boshlang\'ich)'
      }
    });

    for (let m = 1; m < monthsCount; m++) {
      const dueDate = new Date(2026, 8 + m, 15);
      await db.installment.create({
        data: {
          tenantId: 1,
          dealId: deal.id,
          dueDate,
          amount: monthlyAmt,
          paid: false,
          productName: deal.productName,
          month: monthNames[dueDate.getMonth()],
          notes: `${m + 1}-oylik to'lov`
        }
      });
    }
  }

  // 8. Telefoniya (CallLog - Aynan 5 ta ovozli yozuv: 2 tasi AI tahlil qilingan, 3 tasi tahlil qilinmoqda)
  const fiveCalls = [
    {
      client: clients[0] || { name: 'Anvar Qodirov', phone: '+998949382106', id: 1 },
      manager: sardor,
      type: 'incoming',
      fromNumber: '+998949382106',
      toNumber: '+998712000000',
      duration: 138,
      recordingUrl: '/audio/real-call-1.mp3',
      transcript: "Operator: Assalomu alaykum, Selo savdo markazi, operator Sardor sizga xizmat qiladi!\nMijoz: Vaalaykum assalom. Yozgi mavsum uchun konditsionerlar bo'yicha ma'lumot olmoqchi edim.\nOperator: Albatta! Bizda hozir eng ommabop Hofmann 12 va Artel 12 inverter modellarimiz bor. 35-40 kvadrat metrgacha juda yaxshi sovutadi va elektr energiyasini 40% tejaydi.\nMijoz: Narxi qancha va bo'lib to'lash imkoniyati bormi?\nOperator: Ha, Selo-Nasiya orqali 40% boshlang'ich badal bilan qolgan summani 6 oyga foizsiz bo'lib to'lashingiz mumkin. Rasmiylashtirish uchun faqat pasport kerak, ortiqcha hujjatlarsiz!\nMijoz: O'rnatish ham ichidami yoki qo'shimcha to'lov bo'ladimi?\nOperator: O'rnatish va Toshkent bo'ylab yetkazib berish mutlaqo bepul! Bugun buyurtma qilsangiz, ertaga soat 14:00 gacha montaj ustalari o'rnatib berishadi.\nMijoz: Juda yaxshi shartlar ekan, manzilimni yozib oling, buyurtma qilaman.\nOperator: Ajoyib tanlov! Hozir buyurtmangizni rasmiylashtiraman va tasdiq SMSini yuboraman. Xaridingiz uchun rahmat!",
      aiSummary: "Muvaffaqiyatli sotuv konversiyasi — Mijoz Hofmann 12 konditsioneri va Selo-Nasiya to'lov shartlariga qiziqdi, barcha savollariga javob olib xaridga 100% rozi bo'ldi.",
      aiCustomerSummary: "Mijoz 35-40 m² xona uchun sifatli konditsioner qidirmoqda. U Hofmann 12 inverter modelining energiya tejamkorligi, kafolat muddati, narxi hamda Selo-Nasiya bo'lib to'lash imkoniyatiga (40% boshlang'ich to'lov, 6 oy foizsiz) alohida qiziqdi. Bepul o'rnatish xizmati borligi mijozning yakuniy qaroriga ijobiy ta'sir ko'rsatdi.",
      aiOperatorSummary: "Operator Sardor Aliyev o'zini tanishtirib, korporativ standartlar asosida xushmuomala muloqot olib bordi. Mijozning ehtiyojini tezkor aniqlab, maydonga to'g'ri keluvchi optimal modelni tavsiya qildi. Qo'shimcha afzalliklar (bepul yetkazish va bepul montaj) orqali e'tiroz qoldirmasdan mijozni zudlik bilan buyurtma berishga undadi (Call-to-Action).",
      aiRecommendations: "1. 📱 Mijozga zudlik bilan buyurtma tasdig'i, shartnoma raqami va to'lov rekvizitlari bo'yicha SMS yuborish.\n2. 🚚 Ertaga soat 11:00-14:00 oralig'ida yetkazib berish va o'rnatish ustasini manzilga biriktirish.\n3. ✍️ Selo-Nasiya shartnomasini elektron imzolash uchun mijozga havola yuborish.\n4. ⭐ O'rnatish yakunlangach, mijoz bilan bog'lanib servis sifatini (NPS) baholash.",
      aiScore: 9,
      aiSentiment: 'positive',
      isAnalyzed: true,
      day: 2, hour: 11, min: 30
    },
    {
      client: clients[1] || { name: 'Rustam Aliyev', phone: '+998955556677', id: 2 },
      manager: dilnoza,
      type: 'incoming',
      fromNumber: '+998955556677',
      toNumber: '+998712000000',
      duration: 92,
      recordingUrl: '/audio/real-call-2.mp3',
      transcript: "Operator: Assalomu alaykum! Selo mijozlarga xizmat ko'rsatish markazi, operator Dilnoza sizni eshitadi.\nMijoz: Salom, bugun ertalab buyurtma bergan edim, qachon yetkazib berasizlar?\nOperator: Buyurtma raqamingiz yoki telefon raqamingizni aytsangiz, tizimdan tekshirib beraman.\nMijoz: #1024 raqamli buyurtma, Rustam Aliyev nomiga.\nOperator: Rahmat. Bir daqiqa... Ha, buyurtmangiz ombordan chiqarilgan va kuryerga topshirilgan. Hozir haydovchimiz siz tomon yo'lda, soat 16:00 gacha yetkazib boradi.\nMijoz: Tushundim, kelishidan oldin telefon qilsin iltimos.\nOperator: Albatta, haydovchimiz 20 daqiqa oldin siz bilan bog'lanadi. Xizmatimizdan foydalanganingiz uchun rahmat!\nMijoz: Katta rahmat, sog' bo'ling.",
      aiSummary: "Tezkor servis va logistika ko'magi — Buyurtma yetkazilish holati va aniq vaqti bo'yicha mijozga to'liq, xushmuomala ma'lumot berildi.",
      aiCustomerSummary: "Mijoz ertalab rasmiylashtirilgan #1024-sonli buyurtmaning hozirgi holati va yetkazilish vaqtini surishtirdi. O'z vaqtida yetib kelishi va haydovchi oldindan ogohlantirishi mijoz uchun muhim shart edi.",
      aiOperatorSummary: "Operator Dilnoza Karimova mijoz murojaatini xushmuomalalik bilan tingladi, CRM tizimidan bir necha soniyada buyurtmani topdi va logistika holatini aniq tushuntirdi. Haydovchiga oldindan qo'ng'iroq qilish topshirig'ini belgilab, mijozning xavotirini bartaraf etdi.",
      aiRecommendations: "1. 🚚 Haydovchi Akmalga mijoz manziliga yetib borishdan 20 daqiqa oldin qo'ng'iroq qilish eslatmasini yuborish.\n2. 📦 Yetkazib berilgach, mijoz imzolagan qabul qilish dalolatnomasini CRM tizimiga yuklash.\n3. ⭐ Keyingi xaridlari uchun mijozga 5% lik shaxsiy chegirma promo-kodini taqdim etish.",
      aiScore: 8,
      aiSentiment: 'positive',
      isAnalyzed: true,
      day: 2, hour: 12, min: 45
    },
    {
      client: clients[2] || { name: 'Gulbahor Karimova', phone: '+998947776655', id: 3 },
      manager: sardor,
      type: 'outgoing',
      fromNumber: '+998712000000',
      toNumber: '+998947776655',
      duration: 74,
      recordingUrl: '/audio/demo-call-3.mp3',
      transcript: null,
      aiSummary: null,
      aiCustomerSummary: null,
      aiOperatorSummary: null,
      aiRecommendations: null,
      aiScore: null,
      aiSentiment: null,
      isAnalyzed: false,
      day: 2, hour: 14, min: 10
    },
    {
      client: clients[3] || { name: 'Umid Vohidov', phone: '+998957776655', id: 4 },
      manager: dilnoza,
      type: 'incoming',
      fromNumber: '+998957776655',
      toNumber: '+998712000000',
      duration: 105,
      recordingUrl: '/audio/demo-call-4.mp3',
      transcript: null,
      aiSummary: null,
      aiCustomerSummary: null,
      aiOperatorSummary: null,
      aiRecommendations: null,
      aiScore: null,
      aiSentiment: null,
      isAnalyzed: false,
      day: 2, hour: 15, min: 20
    },
    {
      client: clients[4] || { name: 'Sanjar Bekmurodov', phone: '+998989998877', id: 5 },
      manager: sardor,
      type: 'outgoing',
      fromNumber: '+998712000000',
      toNumber: '+998989998877',
      duration: 60,
      recordingUrl: '/audio/demo-call-5.mp3',
      transcript: null,
      aiSummary: null,
      aiCustomerSummary: null,
      aiOperatorSummary: null,
      aiRecommendations: null,
      aiScore: null,
      aiSentiment: null,
      isAnalyzed: false,
      day: 2, hour: 16, min: 5
    }
  ];

  const callLogs = [];
  for (let i = 0; i < fiveCalls.length; i++) {
    const c = fiveCalls[i];
    const when = new Date(2026, 8, c.day, c.hour, c.min);
    callLogs.push({
      tenantId: 1,
      type: c.type,
      status: 'answered',
      fromNumber: c.fromNumber,
      toNumber: c.toNumber,
      clientName: c.client.name,
      duration: c.duration,
      clientId: c.client.id,
      managerId: c.manager.id,
      dealId: allCreatedDeals[i]?.id || null,
      recordingUrl: c.recordingUrl,
      transcript: c.transcript,
      aiSummary: c.aiSummary,
      aiCustomerSummary: c.aiCustomerSummary,
      aiOperatorSummary: c.aiOperatorSummary,
      aiRecommendations: c.aiRecommendations,
      aiScore: c.aiScore,
      aiSentiment: c.aiSentiment,
      aiAnalyzedAt: c.isAnalyzed ? when : null,
      startedAt: when,
      createdAt: when,
      updatedAt: when
    });
  }
  await db.callLog.createMany({ data: callLogs });

  // 9. Instagram (8 ta mijoz, jonli savol-javoblar)
  const igDialogs = [
    {
      client: clients[0],
      username: 'anvar_qodirov_uz',
      messages: [
        { out: false, text: 'Assalomu alaykum, Hofmann 12 konditsioner narxi qancha?' },
        { out: true,  text: 'Va alaykum assalom! Hofmann 12 — 4 200 000 so\'m, o\'rnatib berish va yetkazish bepul.' },
        { out: false, text: 'Nasiya savdoga olsa bo\'ladimi? Boshlang\'ich to\'lovi qancha?' },
        { out: true,  text: 'Ha, albatta! 40% boshlang\'ich to\'lov (1 680 000 so\'m) bilan 3 oyga bo\'lib to\'lashingiz mumkin.' },
        { out: false, text: 'Ajoyib! Manzilim: Toshkent, Chilonzor 9. Ertaga buyurtma bersam bo\'ladimi?' },
        { out: true,  text: 'Albatta, Anvar aka! Ertaga soat 14:00 da yetkazib beramiz.' }
      ]
    },
    {
      client: clients[1],
      username: 'nodira_karimova_uz',
      messages: [
        { out: false, text: 'Salom, Artel 350L muzlatgich omborda bormi?' },
        { out: true,  text: 'Assalomu alaykum! Ha, omborda bor. Narxi 5 600 000 so\'m, 3 yil rasmiy kafolati bor.' },
        { out: false, text: 'Samarqand shahriga yetkazib bera olasizlarmi?' },
        { out: true,  text: 'Ha, viloyatlarga 24 soat ichida eshikkacha xavfsiz yetkazamiz.' },
        { out: false, text: 'Katta rahmat! Pasport rasmini telegramdan tashlayman.' }
      ]
    },
    {
      client: clients[2],
      username: 'jamshid_usmonov_90',
      messages: [
        { out: false, text: 'Smart TV Samsung 43 dyuymli televizor qancha?' },
        { out: true,  text: 'Assalomu alaykum, Jamshid aka! Samsung 43" Smart TV 3 900 000 so\'m.' },
        { out: false, text: 'Youtube va Allplay dasturlari o\'rnatilganmi?' },
        { out: true,  text: 'Ha, barcha kerakli ilovalar o\'rnatilgan va sozlangan holda beriladi.' },
        { out: false, text: 'Bo\'ldi, zakaz qilaman, telefonimga aloqaga chiqinglar.' }
      ]
    },
    {
      client: clients[3],
      username: 'shahlo_andijon',
      messages: [
        { out: false, text: 'Kir yuvish mashinasi LG 7kg narxini ayting?' },
        { out: true,  text: 'Assalomu alaykum! LG 7kg bug\'li yuvish funksiyasi bilan — 4 800 000 so\'m.' },
        { out: false, text: 'Karta orqali to\'lov qilsa bo\'ladimi?' },
        { out: true,  text: 'Ha, Click, Payme yoki Uzcard/Humo terminallari orqali to\'lashingiz mumkin.' }
      ]
    },
    {
      client: clients[4],
      username: 'rustam_aliyev_official',
      messages: [
        { out: false, text: 'Gaz plita Artel Grand qora rangi bormi?' },
        { out: true,  text: 'Assalomu alaykum! Ha, to\'liq qora va kulrang ranglari omborda mavjud.' },
        { out: false, text: 'Yetkazib berish xizmati qancha?' },
        { out: true,  text: 'Toshkent shahri va barcha viloyat markazlariga yetkazib berish mutlaqo bepul!' }
      ]
    },
    {
      client: clients[5],
      username: 'zuhra_ergasheva_buxoro',
      messages: [
        { out: false, text: '6-funksiyalik massajor haqida ma\'lumot bering?' },
        { out: true,  text: 'Assalomu alaykum! 6-funksiyalik bel va bo\'yin massajori — 1 800 000 so\'m, isitish tizimi bor.' },
        { out: false, text: 'Buxoro shahriga buyurtma bersam bo\'ladimi?' },
        { out: true,  text: 'Ha, albatta! 1 kunda yetkazib beramiz.' }
      ]
    },
    {
      client: clients[6],
      username: 'otabek_sodiqov_real',
      messages: [
        { out: false, text: 'Oyoq massajori qancha turadi?' },
        { out: true,  text: 'Assalomu alaykum, Otabek aka! Narxi 1 400 000 so\'m.' },
        { out: false, text: 'Qarshi shahriga nechta kunda boradi?' },
        { out: true,  text: 'Ertaga ertalab pochtadan yetib boradi.' }
      ]
    },
    {
      client: clients[7],
      username: 'malika_yuldasheva_tashkent',
      messages: [
        { out: false, text: 'Nasiya savdoga rasmiylashtirish uchun nimalar kerak?' },
        { out: true,  text: 'Assalomu alaykum, Malika opa! Faqatgina pasport va plastik karta kifoya, 10 daqiqada tasdiqlanadi.' },
        { out: false, text: 'Ajoyib, bugun ofisingizga o\'tib shartnoma qilaman.' }
      ]
    }
  ];

  for (let cIdx = 0; cIdx < igDialogs.length; cIdx++) {
    const d = igDialogs[cIdx];
    const cl = d.client;
    const igId = `ig_user_${1000 + cIdx}`;
    await db.client.update({
      where: { id: cl.id },
      data: { instagramId: igId, instagramUsername: d.username }
    });

    for (let mIdx = 0; mIdx < d.messages.length; mIdx++) {
      const msg = d.messages[mIdx];
      const when = new Date(2026, 8, 2 + (cIdx % 10), 10 + mIdx, (mIdx * 11) + cIdx);
      await db.instagramMessage.create({
        data: {
          tenantId: 1,
          messageId: `ig_msg_${cIdx}_${mIdx}`,
          text: msg.text,
          senderId: msg.out ? 'page_selo' : igId,
          recipientId: msg.out ? igId : 'page_selo',
          timestamp: when,
          isOutgoing: msg.out,
          clientId: cl.id,
          createdAt: when
        }
      });
    }
  }

  // 10. Telegram (8 ta mijoz, jonli savol-javoblar)
  const tgDialogs = [
    {
      client: clients[0],
      username: 'anvar_qodirov',
      messages: [
        { out: false, text: 'Salom, do\'konda konditsioner o\'rnatish mutaxassislari bormi?' },
        { out: true,  text: 'Assalomu alaykum! Ha, tajribali ustalarimiz o\'zlari o\'rnatib berishadi.' },
        { out: false, text: 'Rahmat, ertaga kutaman.' }
      ]
    },
    {
      client: clients[1],
      username: 'nodira_karimova',
      messages: [
        { out: false, text: 'Assalomu alaykum, muzlatgich bo\'yicha shartnoma tayyormi?' },
        { out: true,  text: 'Va alaykum assalom! Ha, Nodira opa, shartnomangiz tasdiqlandi.' },
        { out: false, text: 'Katta rahmat sizlarga!' }
      ]
    },
    {
      client: clients[4],
      username: 'rustam_ali_crm',
      messages: [
        { out: false, text: 'Assalomu alaykum! Gaz plitani qachon yetkazib berasizlar?' },
        { out: true,  text: 'Va alaykum assalom, Rustam aka! Haydovchimiz soat 15:00 da manzilingizda bo\'ladi.' },
        { out: false, text: 'Bo\'ldi, kutib olaman, telefonim yoniq.' }
      ]
    },
    {
      client: clients[7],
      username: 'malika_yuldasheva',
      messages: [
        { out: false, text: 'Salom, kir yuvish mashinasiga qo\'shimcha filtr bormi?' },
        { out: true,  text: 'Assalomu alaykum! Ha, komplektda suv filtri sovg\'a qilinadi.' },
        { out: false, text: 'Ajoyib, juda xursandman!' }
      ]
    },
    {
      client: clients[10],
      username: 'shavkat_normatov',
      messages: [
        { out: false, text: 'Smart TV Samsung 43 omborda bormi hozir?' },
        { out: true,  text: 'Assalomu alaykum, Shavkat aka! Ha, omborda bor, narxi 3 900 000 so\'m.' },
        { out: false, text: 'Xorazmga qachon yuborasizlar?' },
        { out: true,  text: 'Bugun kechki pochtaga topshiramiz, ertaga tushda olasiz.' },
        { out: false, text: 'Rahmat katta!' }
      ]
    },
    {
      client: clients[14],
      username: 'sanjar_bekmurodov',
      messages: [
        { out: false, text: 'Nasiyaga oylik to\'lovni qanday to\'lasam bo\'ladi?' },
        { out: true,  text: 'Assalomu alaykum, Sanjar aka! Click yoki Payme ilovasi orqali to\'g\'ridan-to\'g\'ri to\'lashingiz mumkin.' },
        { out: false, text: 'Tushundim, rahmat!' }
      ]
    },
    {
      client: clients[17],
      username: 'feruza_tojiyeva',
      messages: [
        { out: false, text: 'Massajor keldimi omborga?' },
        { out: true,  text: 'Assalomu alaykum, Feruza opa! Ha, yangi partiya keldi, buyurtma berasizmi?' },
        { out: false, text: 'Ha, manzilimga yuboringlar iltimos.' }
      ]
    },
    {
      client: clients[18 % clients.length],
      username: 'davron_rustamov_tg',
      messages: [
        { out: false, text: 'Salom, Smart TV kafolati necha yil?' },
        { out: true,  text: 'Assalomu alaykum! Rasmiy servis markazi kafolati 1 yil beriladi.' },
        { out: false, text: 'Rahmat, bugun zakaz qilaman.' }
      ]
    }
  ];

  for (let cIdx = 0; cIdx < tgDialogs.length; cIdx++) {
    const d = tgDialogs[cIdx];
    const cl = d.client;
    const tgId = `tg_user_${2000 + cIdx}`;
    await db.client.update({
      where: { id: cl.id },
      data: { telegramId: tgId, telegramUsername: d.username }
    });

    for (let mIdx = 0; mIdx < d.messages.length; mIdx++) {
      const msg = d.messages[mIdx];
      const when = new Date(2026, 8, 2 + (cIdx % 10), 11 + mIdx, (mIdx * 13) + cIdx);
      await db.telegramMessage.create({
        data: {
          tenantId: 1,
          messageId: `tg_msg_${cIdx}_${mIdx}`,
          text: msg.text,
          senderId: msg.out ? 'bot_selo' : tgId,
          recipientId: msg.out ? tgId : 'bot_selo',
          timestamp: when,
          isOutgoing: msg.out,
          clientId: cl.id,
          createdAt: when
        }
      });
    }
  }

  // 10. Xodimlar Oyligi va Jarimalar
  await db.managerSalary.upsert({
    where: { managerId: sardor.id },
    update: { baseSalary: 6000000, kpiBonus: 2200000, bonus: 600000, advance: 2000000 },
    create: { tenantId: 1, managerId: sardor.id, baseSalary: 6000000, kpiBonus: 2200000, bonus: 600000, advance: 2000000 }
  });

  await db.managerSalary.upsert({
    where: { managerId: dilnoza.id },
    update: { baseSalary: 5500000, kpiBonus: 1800000, bonus: 400000, advance: 1500000 },
    create: { tenantId: 1, managerId: dilnoza.id, baseSalary: 5500000, kpiBonus: 1800000, bonus: 400000, advance: 1500000 }
  });

  await db.managerFine.create({
    data: {
      tenantId: 1,
      managerId: dilnoza.id,
      amount: 150000,
      reason: 'Reja bo\'yicha kechiktirilgan qayta qo\'ng\'iroq',
      month: '2026-09'
    }
  });

  // 11. Xarajatlar (Expenses — Har xil toifalar bo'yicha JAMI 14 000 000 UZS)
  const expensesList = [
    { category: 'marketing', amount: 2800000, description: 'Meta Target & Instagram Reels reklama kampaniyasi', day: 2 },
    { category: 'marketing', amount: 2000000, description: 'Telegram kanallarda e\'lonlar va blogger integratsiyasi', day: 2 },
    { category: 'ofis',      amount: 2800000, description: 'Ofis va savdo do\'koni oylik ijara to\'lovi', day: 2 },
    { category: 'ofis',      amount: 700000,  description: 'Elektr energiyasi va yuqori tezlikdagi optik internet', day: 2 },
    { category: 'transport', amount: 2000000, description: 'Viloyatlar bo\'ylab zakazlarni yetkazib berish xizmati', day: 2 },
    { category: 'transport', amount: 1200000, description: 'Shahar ichi tezkor kuryerlik to\'lovlari', day: 2 },
    { category: 'maosh',     amount: 1500000, description: 'Texnik xodimlar va operatorlar qo\'shimcha rag\'batlantirish', day: 2 },
    { category: 'boshqa',    amount: 1000000, description: 'Firma qutilari, qadoqlash materiallari va kantselyariya', day: 2 }
  ];

  for (const exp of expensesList) {
    const expDate = new Date(2026, 8, exp.day, 12, 0);
    await db.expense.create({
      data: {
        tenantId: 1,
        category: exp.category,
        amount: exp.amount,
        description: exp.description,
        date: expDate,
        createdAt: expDate,
        updatedAt: expDate
      }
    });
  }

  // 12. Vazifalar (Tasks)
  await db.task.createMany({
    data: [
      { tenantId: 1, title: 'Muzlatgich yetkazib berish — Farg\'ona', priority: 'high', dueDate: new Date(2026, 8, 3, 9, 0), assignedToId: sardor.id, createdById: admin.id },
      { tenantId: 1, title: 'Konditsioner o\'rnatish — Samarqand', priority: 'medium', dueDate: new Date(2026, 8, 3, 14, 0), assignedToId: dilnoza.id, createdById: admin.id },
      { tenantId: 1, title: 'Nasiya shartnomalarini solishtirish', priority: 'normal', dueDate: new Date(2026, 8, 4, 11, 0), assignedToId: admin.id, createdById: admin.id }
    ]
  });

  // 13. Marketing xarajatlari jurnali (MarketingLog).
  // Bu Xarajatlar jadvalidagi "marketing" toifasidan ALOHIDA jadval —
  // /marketing sahifasi va CPL/ROI kanal bo'yicha taqsimoti shundan
  // o'qiydi. Xarajatlar bo'sh bo'lmasa ham, bu jadval bo'sh qolsa
  // /marketing sahifasi "ma'lumot yo'q" ko'rsatib qolardi.
  await db.marketingLog.createMany({
    data: [
      { tenantId: 1, date: new Date(2026, 8, 1), channel: 'instagram', campaign: 'Sentabr — Maishiy texnika', spent: 1800000, leads: 11 },
      { tenantId: 1, date: new Date(2026, 8, 1), channel: 'facebook',  campaign: 'Target — Konditsioner',    spent: 1200000, leads: 8 },
      { tenantId: 1, date: new Date(2026, 8, 2), channel: 'telegram',  campaign: 'Bot orqali savol-javob',    spent: 400000,  leads: 6 },
      { tenantId: 1, date: new Date(2026, 8, 5), channel: 'tiktok',    campaign: 'Massajor reels',            spent: 400000,  leads: 4 }
    ]
  });

  console.log('🎉 [SeedService] Barcha 120 ta sdelka va o\'zaro bog\'langan modullar muvaffaqiyatli yuklandi!');
}

module.exports = { seedFullBusinessData };
