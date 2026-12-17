const { XMLParser } = require('fast-xml-parser');
const prisma = require('../config/database');

/**
 * 1C:Enterprise "Обмен с сайтом" (CommerceML 2) integratsiyasi.
 *
 * Bu — 1C'ning tovar katalogi va narx/qoldiqlarni tashqi saytlarga
 * uzatish uchun ishlatadigan rasmiy, keng tarqalgan standarti (deyarli
 * har qanday 1C:Savdo/Nasiya/Roznitsa konfiguratsiyasida tayyor holda
 * mavjud — mijoz alohida dasturlash qilmasdan, faqat 1C ichida
 * "Настройка обмена с сайтом" bo'limida shu integratsiyaning webhook
 * manzilini ko'rsatadi).
 *
 * Protokol oqimi (1C tomonidan chaqiriladi):
 *   GET  ?type=catalog&mode=checkauth   -> "success\n<cookie_name>\n<cookie_value>"
 *   GET  ?type=catalog&mode=init        -> "zip=no\nfile_limit=<bytes>"
 *   POST ?type=catalog&mode=file&filename=import.xml   (body = fayl matni)
 *   GET  ?type=catalog&mode=import&filename=import.xml -> "success"
 *
 * import.xml — mahsulotlar katalogi (nomi, GUID).
 * offers.xml — narx va qoldiqlar (faqat GUID bor, nomi yo'q — shuning
 * uchun OneCProductMap orqali avval saqlangan GUID->nom bog'lanishi
 * kerak).
 *
 * Diqqat: to'liq spetsifikatsiya fayllarni zip'lab, bir nechta qismga
 * bo'lib yuborishni ham qo'llab-quvvatlaydi — biz "zip=no" deb javob
 * berib buni soddalashtiramiz (deyarli barcha kichik-o'rta biznes
 * kataloglar uchun yetarli, file_limit yetarlicha katta qilib
 * qo'yilgan).
 */

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  trimValues: true
});

function asArray(val) {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

/**
 * import.xml (Классификатор + Товары) ni tahlil qilib, [{externalId, name}] qaytaradi.
 */
function parseCatalogXml(xmlText) {
  const doc = xmlParser.parse(xmlText);
  const root = doc['КоммерческаяИнформация'];
  if (!root) return [];

  const catalog = root['Каталог'];
  if (!catalog) return [];

  const tovары = catalog['Товары'] && catalog['Товары']['Товар'];
  const items = asArray(tovары);

  return items
    .map((t) => ({
      externalId: String(t['Ид'] || '').trim(),
      name: String(t['Наименование'] || '').trim()
    }))
    .filter((p) => p.externalId && p.name);
}

/**
 * offers.xml (ПакетПредложений/Предложения) ni tahlil qilib,
 * [{externalId, quantity, price}] qaytaradi.
 */
function parseOffersXml(xmlText) {
  const doc = xmlParser.parse(xmlText);
  const root = doc['КоммерческаяИнформация'];
  if (!root) return [];

  const pack = root['ПакетПредложений'];
  if (!pack) return [];

  const predl = pack['Предложения'] && pack['Предложения']['Предложение'];
  const items = asArray(predl);

  return items
    .map((o) => {
      const externalId = String(o['Ид'] || '').trim();
      const quantity = Number(o['Количество']) || 0;

      let price = null;
      const cenyBlock = o['Цены'] && o['Цены']['Цена'];
      const prices = asArray(cenyBlock);
      if (prices.length > 0) {
        const first = prices[0];
        price = Number(first['ЦенаЗаЕдиницу']) || null;
      }

      return { externalId, quantity, price };
    })
    .filter((o) => o.externalId);
}

/**
 * import.xml'dan kelgan mahsulotlarni OneCProductMap (GUID -> nom) va
 * ProductCatalog'ga yozadi. Endi keyin keladigan offers.xml shu nomga
 * qarab qoldiq/narxni to'g'ri mahsulotga yoza oladi.
 */
async function applyCatalogImport(tenantId, xmlText) {
  const products = parseCatalogXml(xmlText);
  let count = 0;

  for (const p of products) {
    await prisma.oneCProductMap.upsert({
      where: { tenantId_externalId: { tenantId, externalId: p.externalId } },
      update: { productName: p.name },
      create: { tenantId, externalId: p.externalId, productName: p.name }
    });

    // ProductCatalog'da (name) uchun noyob kalit yo'q — Prisma upsert
    // ishlata olmaymiz, avval qidirib keyin create/update qilamiz.
    const existingProduct = await prisma.productCatalog.findFirst({ where: { tenantId, name: p.name } });
    if (!existingProduct) {
      await prisma.productCatalog.create({ data: { tenantId, name: p.name } });
    }
    count++;
  }

  return count;
}

/**
 * offers.xml'dan kelgan narx/qoldiqlarni WarehouseStock va
 * ProductCatalog.price'ga yozadi. Mahsulot nomi OneCProductMap orqali
 * topiladi — agar hali import.xml kelmagan bo'lsa (xarita bo'sh), shu
 * GUID o'tkazib yuboriladi (keyingi safar import.xml kelganda tuzatiladi).
 */
async function applyOffersImport(tenantId, xmlText) {
  const offers = parseOffersXml(xmlText);
  let updated = 0;
  let skipped = 0;

  for (const o of offers) {
    const mapped = await prisma.oneCProductMap.findUnique({
      where: { tenantId_externalId: { tenantId, externalId: o.externalId } }
    });
    if (!mapped) {
      skipped++;
      continue;
    }

    await prisma.warehouseStock.upsert({
      where: {
        tenantId_warehouse_productName_color: {
          tenantId, warehouse: '1C', productName: mapped.productName, color: 'oddiy'
        }
      },
      update: { stock: o.quantity },
      create: { tenantId, warehouse: '1C', productName: mapped.productName, color: 'oddiy', stock: o.quantity }
    });

    if (o.price !== null) {
      const existing = await prisma.productCatalog.findFirst({ where: { tenantId, name: mapped.productName } });
      if (existing) {
        await prisma.productCatalog.update({ where: { id: existing.id }, data: { price: o.price } });
      } else {
        await prisma.productCatalog.create({ data: { tenantId, name: mapped.productName, price: o.price } });
      }
    }
    updated++;
  }

  return { updated, skipped };
}

/**
 * Yuklangan faylni turiga qarab (nomiga qarab taxmin qilib) to'g'ri
 * tahlilchiga yuboradi. 1C odatda `import.xml`, `offers.xml` yoki
 * ko'p qismli holda `import_2.xml` kabi nomlar yuboradi.
 */
async function processUploadedFile(tenantId, filename, content) {
  const lower = (filename || '').toLowerCase();
  if (lower.includes('offer')) {
    return { type: 'offers', result: await applyOffersImport(tenantId, content) };
  }
  // Standart holat — import.xml (yoki uning bo'lingan qismlari) katalog hisoblanadi.
  return { type: 'catalog', result: { count: await applyCatalogImport(tenantId, content) } };
}

module.exports = {
  parseCatalogXml,
  parseOffersXml,
  applyCatalogImport,
  applyOffersImport,
  processUploadedFile
};
