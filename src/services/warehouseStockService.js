/**
 * OMBOR <-> SDELKA — zaxirani sotuvga bog'lovchi yagona manba.
 * ═══════════════════════════════════════════════════════════════
 * Ilgari shu mantiq (rangni aniqlash, zaxirani ayirish/qaytarish)
 * routes/deals.js ichida 5 xil joyda deyarli bir xil holda
 * takrorlangan edi — biror joyda xato tuzatilsa, qolganlarida
 * qolib ketardi. Endi barchasi shu yerdan chaqiriladi.
 *
 * ASOSIY QOIDA: sdelka "sotildi" bosqichiga o'tayotganda, agar
 * tanlangan ombor+rangda zaxira YETARLI BO'LMASA — sotuv rad etiladi
 * (StockError otiladi). Ombor sonlari hech qachon "yolg'on" ko'rsatmasin.
 */

const prisma = require('../config/database');

class StockError extends Error {
  constructor(message) {
    super(message);
    this.code = 'INSUFFICIENT_STOCK';
  }
}

/**
 * Sdelkada rang aniq ko'rsatilmagan bo'lsa (eski yozuvlar, erkin matn
 * bilan kiritilgan holatlar), shu ombor/mahsulot uchun eng mos rangni
 * taxmin qiladi. Yangi interfeys (rang tanlovchi, zaxirasi 0 bo'lgan
 * ranglarni bloklaydigan) orqali kiritilgan sdelkalarda bu funksiya
 * deyarli chaqirilmaydi — chunki rang aniq tanlangan bo'ladi.
 */
async function resolveStockColor(tenantId, warehouse, productName, requestedColor) {
  // Variantsiz rejim (Oziq-ovqat / Umumiy) — variant umuman hisobga olinmaydi
  const cfg = await require('./warehouseVariants').getConfig(tenantId);
  if (cfg.variantEnabled === false) return 'oddiy';
  if (requestedColor && requestedColor.trim() && requestedColor.trim().toLowerCase() !== 'oddiy') {
    return requestedColor.trim();
  }

  if (!productName || !warehouse) return requestedColor || 'oddiy';

  try {
    const existingStocks = await prisma.warehouseStock.findMany({
      where: { tenantId, productName, warehouse }
    });

    if (existingStocks && existingStocks.length > 0) {
      const withStock = existingStocks.filter(s => s.stock > 0 && s.color && s.color.trim().toLowerCase() !== 'oddiy');
      if (withStock.length > 0) {
        withStock.sort((a, b) => b.stock - a.stock);
        return withStock[0].color;
      }
      const anyWithStock = existingStocks.filter(s => s.stock > 0);
      if (anyWithStock.length > 0) {
        return anyWithStock[0].color;
      }
      const nonOddiyOnly = existingStocks.filter(s => s.color && s.color.trim().toLowerCase() !== 'oddiy');
      if (nonOddiyOnly.length > 0) {
        return nonOddiyOnly[0].color;
      }
      return existingStocks[0].color || 'oddiy';
    }

    const anyStocks = await prisma.warehouseStock.findMany({
      where: { tenantId, productName }
    });
    const nonOddiy = (anyStocks || []).filter(s => s.color && s.color.trim().toLowerCase() !== 'oddiy');
    if (nonOddiy.length > 0) {
      nonOddiy.sort((a, b) => b.stock - a.stock);
      return nonOddiy[0].color;
    }
  } catch (e) {}

  return 'oddiy';
}

/** Joriy zaxira miqdorini qaytaradi (yozuv bo'lmasa 0). */
async function getCurrentStock(tenantId, warehouse, productName, color) {
  if (!warehouse || !productName) return null;
  const row = await prisma.warehouseStock.findUnique({
    where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color: color || 'oddiy' } }
  });
  return row ? row.stock : 0;
}

/**
 * Sdelka "sotildi" bosqichiga o'tishidan OLDIN chaqiriladi. Zaxira
 * yetarli bo'lmasa StockError otadi (chaqiruvchi buni 400 javobiga
 * aylantiradi) — sdelka bosqichi hech qachon o'zgarmaydi, ombor
 * hisobi hech qachon manfiyga tushmaydi.
 *
 * Aniqlangan rangni qaytaradi — chaqiruvchi keyinroq decrementStock'ga
 * shuni uzatadi, shunda ikkinchi marta rang qidirilmaydi.
 */
async function assertStockAvailable(tenantId, warehouse, productName, requestedColor) {
  if (!warehouse || !productName) return requestedColor || 'oddiy';

  const itemColor = await resolveStockColor(tenantId, warehouse, productName, requestedColor);
  const stock = await getCurrentStock(tenantId, warehouse, productName, itemColor);

  if ((stock || 0) < 1) {
    const displayColor = itemColor && itemColor !== 'oddiy' ? ` (${itemColor})` : '';
    throw new StockError(
      `"${warehouse}"da "${productName}"${displayColor} zaxirasi tugagan (${stock || 0} ta qoldi) — sdelkani "sotildi" bosqichiga o'tkazib bo'lmaydi.`
    );
  }

  return itemColor;
}

/**
 * Zaxirani 1 donaga kamaytiradi va logga yozadi. `client` — oddiy
 * `prisma` yoki tranzaksiya ichida bo'lsa `tx` bo'lishi mumkin.
 */
async function decrementStock(client, { tenantId, warehouse, productName, color, dealId, userName, notes }) {
  const itemColor = color || 'oddiy';
  await client.warehouseStock.upsert({
    where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color: itemColor } },
    update: { stock: { decrement: 1 } },
    create: { tenantId, warehouse, productName, color: itemColor, stock: -1 }
  });
  await client.warehouseLog.create({
    data: { tenantId, warehouse, productName, color: itemColor, changeQty: -1, action: 'ship', dealId, notes: notes || null, userName: userName || null }
  });
  await client.deal.update({ where: { id: dealId }, data: { stockDecremented: true } });
}

/** Avval ayirilgan zaxirani qaytaradi (sdelka rad etilsa/bekor qilinsa). */
async function revertStock(client, { tenantId, warehouse, productName, color, dealId, userName, notes }) {
  const itemColor = color || 'oddiy';
  await client.warehouseStock.upsert({
    where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color: itemColor } },
    update: { stock: { increment: 1 } },
    create: { tenantId, warehouse, productName, color: itemColor, stock: 1 }
  });
  await client.warehouseLog.create({
    data: { tenantId, warehouse, productName, color: itemColor, changeQty: 1, action: 'return', dealId, notes: notes || null, userName: userName || null }
  });
  await client.deal.update({ where: { id: dealId }, data: { stockDecremented: false } });
}

module.exports = {
  StockError,
  resolveStockColor,
  getCurrentStock,
  assertStockAvailable,
  decrementStock,
  revertStock
};
