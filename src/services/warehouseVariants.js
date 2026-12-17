/**
 * OMBOR REJIMI — korxonaning ombor sozlamasini o'qish va variantlarni
 * rejimga moslash.
 * ═══════════════════════════════════════════════════════════════
 * • getConfig(tenantId) — CompanySettings.warehouseConfig (tozalangan).
 * • summary(tenantId)   — omborda bugun qaysi variant qiymatlari bor
 *   (rejim almashtirishdan OLDIN foydalanuvchiga ko'rsatiladi).
 * • mergeVariants(tx)   — barcha variant qatorlarini mahsulot × ombor
 *   bo'yicha bitta 'oddiy' qatoriga yig'adi (jami qoldiq o'zgarmaydi).
 *   Variantsiz rejimga (Oziq-ovqat / Umumiy) o'tishda kerak: aks holda
 *   "qora" qatoridagi 5 dona sotuvda ko'rinmay qolardi.
 *
 * Variant qiymatini rejimga moslash: config/warehouseConfig.variantOf.
 */
const prisma = require('../config/database');
const whConfig = require('../config/warehouseConfig');

const isPlain = (c) => !c || String(c).trim().toLowerCase() === 'oddiy';

async function getConfig(tenantId, db) {
  try {
    const s = await (db || prisma).companySettings.findFirst({ where: { tenantId }, select: { warehouseConfig: true } });
    return whConfig.oqi(s && s.warehouseConfig);
  } catch (e) {
    return whConfig.standart();
  }
}

/** Omborda mavjud variant qiymatlari: [{ value, products, stock }] (eng ko'pi birinchi). */
async function summary(tenantId) {
  const rows = await prisma.warehouseStock.findMany({ where: { tenantId }, select: { productName: true, color: true, stock: true } });
  const map = {};
  const products = new Set();
  let rowCount = 0;
  rows.forEach(r => {
    if (isPlain(r.color)) return;
    rowCount++;
    const k = r.color.trim();
    const m = map[k] || (map[k] = { value: k, products: new Set(), stock: 0 });
    m.products.add(r.productName); m.stock += Number(r.stock) || 0;
    products.add(r.productName);
  });
  const values = Object.values(map)
    .map(m => ({ value: m.value, products: m.products.size, stock: m.stock }))
    .sort((a, b) => b.products - a.products || b.stock - a.stock);
  return { values, productCount: products.size, rowCount };
}

/**
 * Variantlarni birlashtirish (tranzaksiya ichida chaqiriladi).
 * Har mahsulot × ombor: barcha qatorlar qoldig'i yig'iladi → 'oddiy' qatori,
 * qolgan qatorlar o'chiriladi; tarixga bitta 'adjust' yozuv (miqdor 0 —
 * jami o'zgarmaydi, izohda nima birlashtirilgani).
 * Ochiq (hali yechilmagan) sdelkalardagi variant ham tozalanadi.
 */
async function mergeVariants(tx, tenantId, userName) {
  const rows = await tx.warehouseStock.findMany({ where: { tenantId } });
  const groups = {};
  rows.forEach(r => {
    const k = r.warehouse + '\u0000' + r.productName;
    (groups[k] || (groups[k] = [])).push(r);
  });
  let merged = 0;
  for (const k of Object.keys(groups)) {
    const g = groups[k];
    const named = g.filter(r => !isPlain(r.color));
    if (!named.length) continue;
    const total = g.reduce((s, r) => s + (Number(r.stock) || 0), 0);
    const { warehouse, productName } = g[0];
    for (const r of g) if (r.color !== 'oddiy') await tx.warehouseStock.delete({ where: { id: r.id } });
    await tx.warehouseStock.upsert({
      where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color: 'oddiy' } },
      update: { stock: total },
      create: { tenantId, warehouse, productName, color: 'oddiy', stock: total }
    });
    await tx.warehouseLog.create({
      data: {
        tenantId, warehouse, productName, color: 'oddiy', changeQty: 0, action: 'adjust', userName: userName || null,
        notes: ('Variantlar birlashtirildi: ' + named.map(r => r.color + ' ' + r.stock).join(', ') + ' → jami ' + total).slice(0, 500)
      }
    });
    merged += named.length;
  }
  await tx.deal.updateMany({
    where: { tenantId, stockDecremented: false, NOT: { productColor: 'oddiy' } },
    data: { productColor: 'oddiy' }
  });
  return { merged };
}

module.exports = { getConfig, summary, mergeVariants, isPlain };
