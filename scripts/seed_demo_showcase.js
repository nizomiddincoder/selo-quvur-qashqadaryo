/**
 * Demo/taqdimot ma'lumotlarini to'ldirish — mijozga ko'rsatish uchun.
 *
 * Bu skript mavjud biznes ma'lumotlariga TEGMAYDI: faqat yangi, aniq
 * "DEMO" belgisi bilan izohlangan qatorlar qo'shadi (xodimlar, mahsulot
 * katalogi, mijozlar, sdelkalar, xarajatlar). Real xodimlar, real
 * qarzdorlik yozuvlari, real KPI/maosh hisob-kitoblari o'zgarmaydi.
 *
 * Ishga tushirish:
 *   node scripts/seed_demo_showcase.js
 *
 * Qayta ishga tushirish xavfsiz emas — har safar YANGI xodim/mijoz/sdelka
 * qo'shadi (idempotent emas). Ikki marta ishga tushirmang; agar xato
 * ketsa, avval quyidagi tozalash so'rovini qo'lda bajaring:
 *   DELETE FROM "Deal" WHERE title = 'DEMO';
 *   DELETE FROM "Client" WHERE phone LIKE '+998901%';
 *   DELETE FROM "ProductCatalog" WHERE notes = 'DEMO';
 *   DELETE FROM "Expense" WHERE description LIKE 'DEMO %';
 *   DELETE FROM "ManagerSalary" WHERE "managerId" IN (SELECT id FROM "User" WHERE email LIKE '%.demo@selo.uz');
 *   DELETE FROM "User" WHERE email LIKE '%.demo@selo.uz';
 *
 * "Operatorlar Online Ish Vaqti" jadvali bazada saqlanmaydi (server
 * xotirasida, jonli heartbeat orqali) — bu skript uni to'ldira olmaydi.
 * Demo xodimlar hisobiga (parol pastda) kirib, brauzer tabini ochiq
 * qoldirsangiz, ular avtomatik "Aktiv" ko'rinadi.
 */
require('dotenv').config();
const { assertDestructiveAllowed } = require('./_guard');
assertDestructiveAllowed('scripts/seed_demo_showcase.js', "bazaga namoyish uchun soxta xodim, mijoz, sdelka va xarajat yozuvlarini qo'shadi");

const bcrypt = require('bcryptjs');
const prisma = require('../src/config/database');

const TAG = 'DEMO';
const DEMO_PASSWORD = 'Demo12345!';

const PRODUCTS = [
  { name: 'Konditsioner 12000BTU',   cost: 3200000 },
  { name: 'Muzlatgich Beko',         cost: 5500000 },
  { name: 'Kir yuvish mashinasi LG', cost: 4000000 },
  { name: 'Televizor 55 dyuym',      cost: 6800000 },
  { name: 'Mikrotalqinli pech',      cost: 900000 },
  { name: 'Konvektor isitgich',      cost: 650000 },
];

const CLIENT_NAMES = [
  ['Otabekov Jasur', 'Toshkent'], ['Yusupova Malika', 'Samarqand'], ['Rashidov Anvar', "Farg'ona"],
  ['Nabieva Zilola', 'Buxoro'], ['Tursunov Sherzod', 'Andijon'], ['Qodirova Gulnora', 'Namangan'],
  ['Ergashev Bobur', 'Qarshi'], ['Saidova Nigora', 'Nukus'], ['Islomov Diyor', 'Jizzax'],
  ['Umarova Feruza', 'Termiz'], ['Rustamov Aziz', 'Toshkent'], ['Karimova Sevara', 'Samarqand'],
  ['Xolmatov Sardor', "Farg'ona"], ['Abdullayeva Madina', 'Buxoro'], ['Mirzayev Jahongir', 'Andijon'],
];

const STAFF = [
  { fullName: 'Sardor Aliyev',    email: 'sardor.demo@selo.uz',  role: 'manager',  baseSalary: 4000000, kpiBonus: 800000, advance: 500000 },
  { fullName: 'Dilnoza Karimova', email: 'dilnoza.demo@selo.uz', role: 'manager',  baseSalary: 3500000, kpiBonus: 650000, advance: 0 },
  { fullName: 'Bekzod Yusupov',   email: 'bekzod.demo@selo.uz',  role: 'operator', baseSalary: 3000000, kpiBonus: 400000, advance: 200000 },
];

const SOURCES = ['target', 'instagram', 'telegram', 'phone', 'office'];

// /api/dashboard/product-popularity only counts deals whose stage name is
// EXACTLY one of a short hardcoded list, and 'Yutilgan' is not in it — so
// splitting "won" deals across both 'Yutilgan' and '100% Zakaz' feeds both
// the "100% Zakaz" KPI *and* the "Mahsulotlar ulushi" chart from the same
// real rows, instead of the chart staying empty no matter how much you sell.
const PLAN = [
  { stage: 'Yangi',          count: 6,  manager: false, paid: 0 },
  { stage: 'Muzokaralar',    count: 5,  manager: true,  paid: 0 },
  { stage: 'Taklif',         count: 4,  manager: true,  paid: 0 },
  { stage: 'Yutilgan',       count: 10, manager: true,  paid: 1 },
  { stage: '100% Zakaz',     count: 8,  manager: true,  paid: 1 },
  { stage: "Yo'qotilgan",    count: 3,  manager: true,  paid: 0, lost: true },
  { stage: 'Shopirdagi pul', count: 4,  manager: true,  paid: 0.5 },
  { stage: 'Nasiya Desco',   count: 3,  manager: true,  paid: 0.4 },
  { stage: 'Nasiya Ishonch', count: 2,  manager: true,  paid: 0.4 },
  { stage: 'Nasiya Baraka',  count: 2,  manager: true,  paid: 0.4 },
];

function pick(arr, i) { return arr[i % arr.length]; }
function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d; }

async function main() {
  const tenantId = 1;
  console.log('🚀 Demo ma\'lumotlar yaratilmoqda...\n');

  // 1. Xodimlar + Oylik/KPI
  const existingDemoUser = await prisma.user.findFirst({ where: { email: { endsWith: '.demo@selo.uz' } } });
  if (existingDemoUser) {
    console.error('❌ Demo xodimlar allaqachon mavjud (masalan: ' + existingDemoUser.email + ').');
    console.error('   Qayta ishga tushirishdan oldin fayl boshidagi tozalash SQL\'ini bajaring.');
    process.exit(1);
  }

  const hash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const staffUsers = [];
  for (const s of STAFF) {
    const u = await prisma.user.create({
      data: { email: s.email, password: hash, fullName: s.fullName, role: s.role, tenantId }
    });
    await prisma.managerSalary.create({
      data: { managerId: u.id, baseSalary: s.baseSalary, kpiBonus: s.kpiBonus, advance: s.advance, tenantId }
    });
    staffUsers.push(u);
  }
  console.log(`✅ ${staffUsers.length} ta xodim + Oylik/KPI yaratildi`);

  // 2. Mahsulot katalogi (tan narxlar)
  for (const p of PRODUCTS) {
    await prisma.productCatalog.create({ data: { name: p.name, price: p.cost, notes: TAG, tenantId } });
  }
  console.log(`✅ ${PRODUCTS.length} ta mahsulot (tan narx bilan) yaratildi`);

  // 3. Mijozlar
  const clients = [];
  for (const [name, city] of CLIENT_NAMES) {
    const c = await prisma.client.create({
      data: { name, city, phone: '+99890' + String(1000000 + clients.length * 137).slice(-7), tenantId }
    });
    clients.push(c);
  }
  console.log(`✅ ${clients.length} ta mijoz yaratildi`);

  // 4. "100% Zakaz" bosqichi — pipeline'da mavjud bo'lmasa yaratiladi
  // (dashboard.js'ning count100Zakaz/amount100Zakaz KPI'si va
  // product-popularity endpointi aynan shu nomni izlaydi).
  let stage100 = await prisma.pipelineStage.findFirst({ where: { pipelineId: 1, name: '100% Zakaz' } });
  if (!stage100) {
    const maxOrder = await prisma.pipelineStage.aggregate({ where: { pipelineId: 1 }, _max: { order: true } });
    stage100 = await prisma.pipelineStage.create({
      data: { name: '100% Zakaz', color: '#34C759', order: (maxOrder._max.order || 0) + 1, pipelineId: 1, statusType: 'won', isWon: true, tenantId }
    });
    console.log('✅ "100% Zakaz" bosqichi yaratildi');
  } else {
    console.log('ℹ️  "100% Zakaz" bosqichi allaqachon mavjud edi');
  }

  const stageByName = {};
  for (const s of await prisma.pipelineStage.findMany({ where: { pipelineId: 1 } })) stageByName[s.name] = s.id;
  for (const row of PLAN) {
    if (!stageByName[row.stage]) {
      console.error(`❌ Pipeline'da "${row.stage}" bosqichi topilmadi — bu tarif/voronkada bosqich nomlari boshqacha bo'lishi mumkin.`);
      process.exit(1);
    }
  }

  // 5. Sdelkalar
  let idx = 0, clientIdx = 0, dealCount = 0;
  for (const row of PLAN) {
    for (let i = 0; i < row.count; i++) {
      const product = pick(PRODUCTS, idx);
      const amount = Math.round(product.cost * (1.3 + (idx % 4) * 0.05) / 10000) * 10000;
      const client = pick(clients, clientIdx++);
      const managerId = row.manager ? staffUsers[idx % staffUsers.length].id : null;
      const source = pick(SOURCES, idx);
      const paidAmount = Math.round(amount * row.paid);
      const status = row.lost ? 'lost' : (row.paid === 1 ? 'won' : 'new');
      // /api/dashboard/sales-by-manager ("Kunlar kesimida" grafigi) faqat
      // shu oyning 1-kunidan bugungacha bo'lgan oralig'ini ko'radi — har
      // 3-sdelkani bugun/kechaga og'diramiz, shu grafik ham bo'sh qolmasin.
      const created = (idx % 3 === 0) ? daysAgo(idx % 2) : daysAgo(2 + Math.floor((idx * 37) % 26));

      await prisma.deal.create({
        data: {
          productName: product.name,
          title: TAG,
          amount, paidAmount,
          costPrice: row.paid > 0 ? product.cost : 0,
          status, source,
          clientId: client.id,
          managerId, ownerId: managerId,
          stageId: stageByName[row.stage],
          pipelineId: 1,
          createdAt: created,
          tenantId
        }
      });
      idx++; dealCount++;
    }
  }
  console.log(`✅ ${dealCount} ta sdelka yaratildi (barcha bosqich va manbalar bo'yicha)`);

  // 6. Xarajatlar
  const EXPENSES = [
    { description: `${TAG} Ofis ijarasi`, amount: 3500000, category: 'rent', daysAgo: 25 },
    { description: `${TAG} Target reklama`, amount: 2200000, category: 'ads', daysAgo: 18 },
    { description: `${TAG} Instagram reklama`, amount: 1400000, category: 'ads', daysAgo: 12 },
    { description: `${TAG} Transport/yetkazish`, amount: 1800000, category: 'logistics', daysAgo: 8 },
    { description: `${TAG} Ofis xarajatlari`, amount: 650000, category: 'other', daysAgo: 3 },
  ];
  for (const e of EXPENSES) {
    await prisma.expense.create({ data: { description: e.description, amount: e.amount, category: e.category, date: daysAgo(e.daysAgo), tenantId } });
  }
  console.log(`✅ ${EXPENSES.length} ta xarajat yaratildi`);

  console.log('\n======================================================');
  console.log('🎉 DEMO MA\'LUMOTLAR TAYYOR');
  console.log('   Demo xodimlar hisobi (parol barchasida bir xil):');
  for (const s of STAFF) console.log(`     ${s.email} / ${DEMO_PASSWORD}`);
  console.log('   "Operatorlar Online" jadvalini to\'ldirish uchun ushbu');
  console.log('   hisoblardan biriga kirib, tabni ochiq qoldiring.');
  console.log('======================================================\n');
}

main()
  .catch((err) => { console.error('❌ Xatolik:', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
