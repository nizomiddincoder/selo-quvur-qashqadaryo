/**
 * OMBOR: nomli varianti bor mahsulotning qoldig'i 0 bo'lgan "oddiy" (fantom)
 * qatorlarini BIR MARTA, aniq korxona uchun tozalash.
 *
 * Ilgari buni `GET /api/warehouse` har ochilishda o'zi qilardi: `stock`
 * tekshirilmas, WarehouseLog yozilmas, xato yutilardi — "Massajor" oddiy=10,
 * Qora=3 bo'lsa sahifa ochilishi 10 donani yo'q qilardi (audit F-04). Endi
 * GET faqat o'qiydi; eski fantom qatorlar faqat shu skript bilan tozalanadi.
 *
 *   # faqat ko'rsatadi (dry-run), hech narsa o'zgarmaydi:
 *   node scripts/cleanup_phantom_oddiy_stock.js --tenant 1
 *
 *   # bajarish:
 *   ALLOW_WAREHOUSE_CLEANUP=true node scripts/cleanup_phantom_oddiy_stock.js --tenant 1 --yes
 *
 * Qoidalar:
 *   • nomzod — color oddiy/Oddiy/ODDIY bo'lgan VA shu mahsulotda (shu korxonada)
 *     boshqa nomli variant mavjud bo'lgan qator;
 *   • birorta nomzodda stock != 0 bo'lsa skript HECH NARSANI o'chirmaydi va
 *     2 kodi bilan chiqadi — qoldiqni oldin nomli variantga qo'lda ko'chiring;
 *   • har o'chirilgan qator uchun WarehouseLog (action: 'cleanup') yoziladi;
 *     o'chirish va log bitta tranzaksiyada.
 */
require('dotenv').config();
const prisma = require('../src/config/database');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const SCRIPT = 'scripts/cleanup_phantom_oddiy_stock.js';
const tenantId = Number(arg('--tenant'));
const confirmed = process.argv.includes('--yes');
const isOddiy = (c) => (c || '').trim().toLowerCase() === 'oddiy';

async function main() {
  if (!Number.isInteger(tenantId) || tenantId <= 0) {
    console.error(`⛔ --tenant <id> majburiy. Masalan: node ${SCRIPT} --tenant 1`);
    return 1;
  }
  if (confirmed && process.env.ALLOW_WAREHOUSE_CLEANUP !== 'true') {
    console.error('⛔ --yes uchun ALLOW_WAREHOUSE_CLEANUP=true muhit o\'zgaruvchisi kerak.');
    return 1;
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true } });
  if (!tenant) {
    console.error(`⛔ Korxona topilmadi: tenantId=${tenantId}`);
    return 1;
  }

  const stocks = await prisma.warehouseStock.findMany({
    where: { tenantId },
    orderBy: [{ productName: 'asc' }, { warehouse: 'asc' }, { color: 'asc' }]
  });

  const byProduct = new Map();
  for (const s of stocks) {
    if (!byProduct.has(s.productName)) byProduct.set(s.productName, []);
    byProduct.get(s.productName).push(s);
  }

  const candidates = [];
  for (const rows of byProduct.values()) {
    if (!rows.some(r => !isOddiy(r.color))) continue; // nomli variant yo'q — "oddiy" haqiqiy qator
    candidates.push(...rows.filter(r => isOddiy(r.color)));
  }

  console.log(`\n🏬 Korxona #${tenant.id} "${tenant.name}" — ${stocks.length} ta zaxira qatori, ${candidates.length} ta fantom "oddiy" nomzod.`);
  if (candidates.length === 0) {
    console.log('✅ Tozalash kerak emas.');
    return 0;
  }

  const refused = candidates.filter(c => c.stock !== 0);
  for (const c of candidates) {
    const flag = c.stock !== 0 ? '❌ RAD ETILDI (stock != 0)' : '🗑  o\'chiriladi';
    console.log(`  ${flag}  #${c.id}  ${c.productName} / ${c.color} / ${c.warehouse}  stock=${c.stock}`);
  }

  if (refused.length) {
    console.error(`\n⛔ ${refused.length} ta nomzodda qoldiq 0 emas — HECH NARSA o'chirilmadi.`);
    console.error('   Qoldiqni oldin nomli variantga ko\'chiring, keyin qayta ishga tushiring.');
    return 2;
  }

  if (!confirmed) {
    console.log(`\nℹ️  Bu dry-run. Bajarish uchun: ALLOW_WAREHOUSE_CLEANUP=true node ${SCRIPT} --tenant ${tenantId} --yes`);
    return 0;
  }

  const ids = candidates.map(c => c.id);
  const logs = candidates.map(c => ({
    tenantId,
    warehouse: c.warehouse,
    productName: c.productName,
    color: c.color,
    changeQty: 0,
    action: 'cleanup',
    notes: `Fantom "oddiy" qator (stock=0, nomli variant mavjud) ${SCRIPT} bilan o'chirildi (id=${c.id})`,
    userName: 'system:cleanup'
  }));

  const [del] = await prisma.$transaction([
    prisma.warehouseStock.deleteMany({ where: { id: { in: ids }, tenantId, stock: 0 } }),
    prisma.warehouseLog.createMany({ data: logs })
  ]);

  console.log(`\n✅ ${del.count} ta fantom qator o'chirildi, ${logs.length} ta WarehouseLog yozildi.`);
  return 0;
}

main()
  .then(code => prisma.$disconnect().catch(() => {}).then(() => process.exit(code)))
  .catch(err => {
    console.error('❌ Xato:', err.message);
    prisma.$disconnect().catch(() => {}).then(() => process.exit(1));
  });
