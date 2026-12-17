const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { protect, requireRole, requireSection, requirePermission, hasPermission } = require('../middleware/auth')
const { sendServerError } = require('../utils/response');
const whConfig = require('../config/warehouseConfig');
const warehouseVariants = require('../services/warehouseVariants');
const stockCount = require('../services/stockCount');

// Variant qiymati — korxona rejimiga mos (variantsiz rejimda har doim 'oddiy')
async function variantFor(req, color) {
  if (!req._whCfg) req._whCfg = await warehouseVariants.getConfig(req.user.tenantId);
  return whConfig.variantOf(req._whCfg, color);
}

// Barcha warehouse endpointlari autentifikatsiya talab qiladi
router.use(protect);
// Operator uchun "Ombor" bo'limi individual ravishda ochilgan bo'lishi kerak
// (admin/manager har doim to'liq kirishga ega, requireSection buni o'zi tekshiradi)
//
// ISTISNO — sotuvchi uchun faqat QOLDIQNI o'qish: sdelka formasida ombor
// tanlash va "nechta bor" ko'rsatish. Ilgari Ombor bo'limi ochilmagan
// operatorda bu so'rovlar 403 olardi: formadagi ombor ro'yxati bo'sh,
// barcha mahsulotlar "0 ta" ko'rinardi. Bu ikki yo'l jurnal, tan narx va
// boshqa ombor ma'lumotini bermaydi, hech narsa yozmaydi.
const SOTUVCHI_QOLDIQ_YOLLARI = new Set(['/availability', '/stock-for-product']);
const omborBolimi = requireSection('warehouse');
router.use((req, res, next) =>
  (req.method === 'GET' && SOTUVCHI_QOLDIQ_YOLLARI.has(req.path)) ? next() : omborBolimi(req, res, next));

// ── GET /api/warehouse/availability — mahsulot × ombor qoldig'i (faqat son) ──
router.get('/availability', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const [rows, stocks] = await Promise.all([
      prisma.warehouse.findMany({ where: { tenantId }, orderBy: { order: 'asc' }, select: { name: true } }),
      prisma.warehouseStock.findMany({ where: { tenantId }, select: { productName: true, warehouse: true, stock: true } })
    ]);
    const names = [...new Set([...rows.map(r => r.name), ...stocks.map(s => s.warehouse).filter(Boolean)])];
    const map = {};
    for (const s of stocks) {
      const it = map[s.productName] || (map[s.productName] = { productName: s.productName, warehouses: Object.fromEntries(names.map(n => [n, 0])), total: 0 });
      const q = Math.max(0, Number(s.stock) || 0);
      if (s.warehouse) it.warehouses[s.warehouse] = (it.warehouses[s.warehouse] || 0) + q;
      it.total += q;
    }
    res.json({ inventory: Object.values(map).sort((a, b) => a.productName.localeCompare(b.productName)), warehouses: names });
  } catch (err) {
    console.error('[Warehouse Availability]', err);
    sendServerError(res, err);
  }
});

// ── GET /api/warehouse — Barcha mahsulotlarni omborlar kesimida olish ──
router.get('/', requireRole('admin', 'manager', 'operator'), async (req, res) => {
  try {
    const [stocks, products, logs, openDeals] = await Promise.all([
      prisma.warehouseStock.findMany({ where: { tenantId: req.user.tenantId }, orderBy: { productName: 'asc' } }),
      prisma.productCatalog.findMany({ where: { tenantId: req.user.tenantId }, orderBy: { name: 'asc' } }),
      prisma.warehouseLog.findMany({
        where: { tenantId: req.user.tenantId },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      // BAND QILINGAN: ombor va mahsulot ko'rsatilgan, hali yechilmagan OCHIQ
      // sdelkalar (jarayonda). Erkin qoldiq = qoldiq − band; sotuvchi mavjud
      // bo'lmagan tovarni ikkinchi marta "sotib" yubormasin.
      prisma.deal.findMany({
        where: {
          tenantId: req.user.tenantId, stockDecremented: false, closedPeriodId: null,
          status: { notIn: ['won', 'lost'] }, warehouse: { not: null }, productName: { not: '' }
        },
        select: { warehouse: true, productName: true, productColor: true, quantity: true }
      })
    ]);

    // reservedMap[productName][colorKey|'*'][warehouse] = miqdor
    // Rang aniq bo'lmasa ('oddiy') — faqat mahsulot darajasida ('*') sanaladi.
    const reservedMap = {};
    for (const d of openDeals) {
      if (!d.warehouse || !d.productName) continue;
      const q = Math.max(1, Math.floor(Number(d.quantity) || 1));
      const color = (d.productColor && d.productColor.trim().toLowerCase() !== 'oddiy') ? d.productColor.trim() : null;
      const pm = reservedMap[d.productName] || (reservedMap[d.productName] = {});
      for (const key of ['*', ...(color ? [color] : [])]) {
        const cm = pm[key] || (pm[key] = {});
        cm[d.warehouse] = (cm[d.warehouse] || 0) + q;
      }
    }

    // GET FAQAT O'QIYDI. Ilgari shu yerda ombor nomlari "Toshkent ombori" /
    // "Qo'qon ombori"ga qayta yozilar (WarehouseStock va WarehouseLog'da,
    // fire-and-forget) va pastda fantom "oddiy" qatorlar o'chirilardi
    // (audit F-04). Omborlar korxonaning o'z Warehouse jadvalidan olinadi —
    // qattiq yozilgan filial nomlari yo'q.

    // Omborlar endi HAR BIR KORXONA o'zi qo'shadigan haqiqiy jadval
    // (Warehouse) — qattiq yozilgan "Toshkent ombori" / "Qo'qon ombori"
    // yo'q. Yangi korxona hali birorta ombor qo'shmagan bo'lsa, ro'yxat
    // chinakam bo'sh bo'ladi (frontend "Birinchi omborni qo'shing" holatini
    // ko'rsatadi) — soxta filial nomi hech qachon ko'rsatilmaydi.
    let warehouseRows = await prisma.warehouse.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { order: 'asc' }
    });

    // O'ZI TUZATUVCHI MIGRATSIYA: agar zaxira yozuvida ombor nomi bor-u,
    // lekin unga mos Warehouse qatori hali yo'q bo'lsa (masalan bu funksiya
    // qo'shilishidan OLDIN yaratilgan eski ma'lumot), avtomatik yaratib
    // qo'yamiz — mavjud mijozning ma'lumoti yo'qolib qolmasligi uchun.
    const knownNames = new Set(warehouseRows.map(w => w.name));
    const stockNames = [...new Set(stocks.map(s => s.warehouse).filter(Boolean))];
    const missingNames = stockNames.filter(n => !knownNames.has(n));
    if (missingNames.length > 0) {
      let nextOrder = warehouseRows.length;
      for (const name of missingNames) {
        try {
          const created = await prisma.warehouse.create({
            data: { tenantId: req.user.tenantId, name, order: nextOrder++ }
          });
          warehouseRows.push(created);
        } catch (e) { /* boshqa parallel so'rov allaqachon yaratgan bo'lishi mumkin */ }
      }
    }

    const allWarehouses = warehouseRows.map(w => w.name);

    const productGroupMap = {};

    // ProductCatalog'dan kelgan mahsulotlarni boshlang'ich qiymat sifatida qo'shish
    products.forEach(p => {
      productGroupMap[p.name] = {
        productName: p.name,
        variants: {}
      };
    });

    // Ombor zaxiralarini qo'shish va guruhlash
    stocks.forEach(s => {
      if (!productGroupMap[s.productName]) {
        productGroupMap[s.productName] = {
          productName: s.productName,
          variants: {}
        };
      }
      
      const colorKey = s.color || 'oddiy';
      if (!productGroupMap[s.productName].variants[colorKey]) {
        productGroupMap[s.productName].variants[colorKey] = {};
        allWarehouses.forEach(w => {
          productGroupMap[s.productName].variants[colorKey][w] = 0;
        });
      }
      productGroupMap[s.productName].variants[colorKey][s.warehouse] = s.stock;
    });

    // Guruhlangan ma'lumotlarni to'g'ri formatga o'tkazish
    const inventory = Object.values(productGroupMap).map(group => {
      // Nomli variantlari (masalan 'hadiya bak') bor mahsulotda qoldig'i 0
      // bo'lgan 'oddiy'/'Oddiy'/'ODDIY' qator — fantom (eski ma'lumot), ro'yxatda
      // ko'rsatilmaydi. Qoldig'i BOR 'oddiy' esa haqiqiy zaxira: yashirilmaydi
      // va yig'indiga kiradi. Ilgari u ham yashirilib, keyin bazadan
      // o'chirilardi (audit F-04). Fantomlarni bazadan tozalash — faqat
      // scripts/cleanup_phantom_oddiy_stock.js (stock≠0 bo'lsa rad etadi, log yozadi).
      const nonOddiyKeys = Object.keys(group.variants).filter(c => c && c.trim().toLowerCase() !== 'oddiy');
      if (nonOddiyKeys.length > 0) {
        Object.keys(group.variants).forEach(c => {
          if (c && c.trim().toLowerCase() === 'oddiy') {
            const qty = Object.values(group.variants[c]).reduce((sum, v) => sum + (v || 0), 0);
            if (qty === 0) delete group.variants[c];
          }
        });
      }

      if (Object.keys(group.variants).length === 0) {
        group.variants['oddiy'] = {};
        allWarehouses.forEach(w => { group.variants['oddiy'][w] = 0; });
      }

      const pReserved = reservedMap[group.productName] || {};
      const emptyWh = () => { const o = {}; allWarehouses.forEach(w => { o[w] = 0; }); return o; };
      const variantsArr = Object.entries(group.variants).map(([color, warehouses]) => {
        const total = Object.values(warehouses).reduce((s, v) => s + (v || 0), 0);
        const reserved = emptyWh();
        Object.entries(pReserved[color] || {}).forEach(([w, q]) => { if (w in reserved) reserved[w] += q; });
        const reservedTotal = Object.values(reserved).reduce((s, v) => s + v, 0);
        return { color, warehouses, total, reserved, reservedTotal };
      }).sort((a, b) => a.color.localeCompare(b.color));

      const productWarehouses = emptyWh();
      let productTotal = 0;
      variantsArr.forEach(v => {
        allWarehouses.forEach(w => { productWarehouses[w] += (v.warehouses[w] || 0); });
        productTotal += v.total;
      });
      const productReserved = emptyWh();
      Object.entries(pReserved['*'] || {}).forEach(([w, q]) => { if (w in productReserved) productReserved[w] += q; });
      const productReservedTotal = Object.values(productReserved).reduce((s, v) => s + v, 0);

      return {
        productName: group.productName,
        warehouses: productWarehouses,
        total: productTotal,
        reserved: productReserved,
        reservedTotal: productReservedTotal,
        variants: variantsArr
      };
    }).sort((a, b) => a.productName.localeCompare(b.productName));

    // Tannarx (katalog narxi) — faqat "Katalog va tan narx" ruxsati borlarga
    const canCost = hasPermission(req.user, 'warehouse.catalog');
    if (canCost) {
      const price = {};
      products.forEach(p => { price[p.name] = Number(p.price) || 0; });
      inventory.forEach(it => { it.price = price[it.productName] || 0; });
    }
    const config = await warehouseVariants.getConfig(req.user.tenantId);
    const drafts = await prisma.stockCount.count({ where: { tenantId: req.user.tenantId, status: 'draft' } });
    res.json({ inventory, logs, warehouses: allWarehouses, config, canCost, openCounts: drafts });
  } catch (err) {
    console.error('[Warehouse GET]', err);
    sendServerError(res, err);
  }
});

// ── OMBORLARNI BOSHQARISH — har bir korxona o'zi qo'shadi/nomlaydi/o'chiradi ──

// GET /api/warehouse/list-warehouses — sozlangan omborlar ro'yxati
router.get('/list-warehouses', requireRole('admin', 'manager', 'operator'), async (req, res) => {
  try {
    const warehouses = await prisma.warehouse.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { order: 'asc' }
    });
    res.json(warehouses);
  } catch (err) {
    console.error('[Warehouse LIST]', err);
    sendServerError(res, err);
  }
});

// POST /api/warehouse/create-warehouse — yangi ombor/filial qo'shish
router.post('/create-warehouse', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const name = (req.body.name || '').trim();
    if (!name) {
      return res.status(400).json({ message: "Ombor nomi kiritilishi shart" });
    }
    const existing = await prisma.warehouse.findFirst({ where: { tenantId: req.user.tenantId, name } });
    if (existing) {
      return res.status(400).json({ message: `"${name}" nomli ombor allaqachon mavjud` });
    }
    const count = await prisma.warehouse.count({ where: { tenantId: req.user.tenantId } });
    const created = await prisma.warehouse.create({
      data: { tenantId: req.user.tenantId, name, order: count }
    });
    res.json({ success: true, warehouse: created, message: `"${name}" ombori qo'shildi` });
  } catch (err) {
    console.error('[Warehouse CREATE]', err);
    sendServerError(res, err);
  }
});

// POST /api/warehouse/rename-warehouse — ombor nomini o'zgartirish
router.post('/rename-warehouse', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const { id, name } = req.body;
    const newName = (name || '').trim();
    if (!id || !newName) {
      return res.status(400).json({ message: "Ombor va yangi nom kiritilishi shart" });
    }
    const wh = await prisma.warehouse.findFirst({ where: { id: Number(id), tenantId: req.user.tenantId } });
    if (!wh) return res.status(404).json({ message: "Ombor topilmadi" });
    if (wh.name === newName) return res.json({ success: true, message: "Nom o'zgarmadi" });

    const clash = await prisma.warehouse.findFirst({ where: { tenantId: req.user.tenantId, name: newName } });
    if (clash) return res.status(400).json({ message: `"${newName}" nomli ombor allaqachon mavjud` });

    await prisma.$transaction([
      prisma.warehouse.update({ where: { id: wh.id }, data: { name: newName } }),
      // Shu ombordagi barcha zaxira va tarix yozuvlari ham yangi nomga
      // ko'chiriladi — aks holda ular "yetim" (hech qanday Warehouse'ga
      // mos kelmaydigan) nom bilan qolib ketardi.
      prisma.warehouseStock.updateMany({ where: { tenantId: req.user.tenantId, warehouse: wh.name }, data: { warehouse: newName } }),
      prisma.warehouseLog.updateMany({ where: { tenantId: req.user.tenantId, warehouse: wh.name }, data: { warehouse: newName } })
    ]);

    res.json({ success: true, message: `Ombor nomi "${newName}"ga o'zgartirildi` });
  } catch (err) {
    console.error('[Warehouse RENAME]', err);
    sendServerError(res, err);
  }
});

// POST /api/warehouse/delete-warehouse — omborni o'chirish (faqat zaxirasi bo'sh bo'lsa)
router.post('/delete-warehouse', requirePermission('warehouse.delete'), async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ message: "Ombor tanlanishi shart" });

    const wh = await prisma.warehouse.findFirst({ where: { id: Number(id), tenantId: req.user.tenantId } });
    if (!wh) return res.status(404).json({ message: "Ombor topilmadi" });

    const totalStock = await prisma.warehouseStock.aggregate({
      where: { tenantId: req.user.tenantId, warehouse: wh.name },
      _sum: { stock: true }
    });
    if ((totalStock._sum.stock || 0) > 0) {
      return res.status(400).json({ message: `"${wh.name}"da hali zaxira bor — avval bo'shatib, keyin o'chiring` });
    }

    await prisma.$transaction([
      prisma.warehouseStock.deleteMany({ where: { tenantId: req.user.tenantId, warehouse: wh.name } }),
      prisma.warehouse.delete({ where: { id: wh.id } })
    ]);

    res.json({ success: true, message: `"${wh.name}" ombori o'chirildi` });
  } catch (err) {
    console.error('[Warehouse DELETE]', err);
    sendServerError(res, err);
  }
});

// ── GET /api/warehouse/stock-for-product — Mahsulot ranglari va zaxirasini olish ──
router.get('/stock-for-product', async (req, res) => {
  try {
    const { productName, warehouse } = req.query;
    if (!productName) {
      return res.json({ variants: [] });
    }

    const where = { productName, tenantId: req.user.tenantId };
    if (warehouse) {
      where.warehouse = warehouse;
    }

    const stocks = await prisma.warehouseStock.findMany({ where });
    const cfg = await warehouseVariants.getConfig(req.user.tenantId);

    // Variant bo'yicha guruhlash (variantsiz rejimda hammasi bitta qoldiq)
    const colorMap = {};
    stocks.forEach(s => {
      const c = whConfig.variantOf(cfg, s.color);
      colorMap[c] = (colorMap[c] || 0) + (s.stock || 0);
    });

    // Nomli variantlari bor mahsulotda qoldig'i 0 bo'lgan 'oddiy' — fantom,
    // yashiriladi. Qoldig'i BOR 'oddiy' esa haqiqiy zaxira (GET / dagi
    // F-04 qoidasi bilan bir xil) — ilgari bu yerda u ham o'chirilib,
    // sotuvchi mavjud tovarni "yo'q" deb ko'rardi.
    const nonOddiyKeys = Object.keys(colorMap).filter(k => k && k.trim().toLowerCase() !== 'oddiy');
    if (nonOddiyKeys.length > 0) {
      Object.keys(colorMap).forEach(k => {
        if (k && k.trim().toLowerCase() === 'oddiy' && !(colorMap[k] > 0)) {
          delete colorMap[k];
        }
      });
    }

    const variants = Object.entries(colorMap).map(([color, stock]) => ({
      color,
      stock: Math.max(0, stock)
    })).sort((a, b) => b.stock - a.stock);

    res.json({ productName, warehouse: warehouse || null, variants, variantEnabled: cfg.variantEnabled !== false, variantLabel: cfg.variantLabel, unit: cfg.unit });
  } catch (err) {
    console.error('[Warehouse Stock For Product]', err);
    sendServerError(res, err);
  }
});

// Ombor nomi — foydalanuvchi yozganidek (faqat chetki bo'shliqlar olib tashlanadi).
// Ilgari Desco davridan qolgan qattiq almashtirish bor edi ("Asosiy ombor" →
// "Toshkent ombori"): SaaS korxonasining qoldig'i mavjud bo'lmagan fantom
// omborga yozilib, bitta mahsulot ikki omborda ko'rinardi.
function normalizeWarehouseName(w) {
  if (!w) return w;
  return String(w).trim();
}

// ── POST /api/warehouse/fill — Omborga tovar qo'shish ──
router.post('/fill', requirePermission('warehouse.fill'), async (req, res) => {
  try {
    let { warehouse, productName, color, qty, notes } = req.body;
    warehouse = normalizeWarehouseName(warehouse);
    const parsedQty = parseInt(qty);
    if (!warehouse || !productName || isNaN(parsedQty) || parsedQty <= 0) {
      return res.status(400).json({ message: "Ombor, mahsulot va to'g'ri miqdor majburiy" });
    }
    const itemColor = await variantFor(req, color);

    await prisma.warehouseStock.upsert({
      where: { tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse, productName, color: itemColor } },
      update: { stock: { increment: parsedQty } },
      create: { tenantId: req.user.tenantId, warehouse, productName, color: itemColor, stock: parsedQty }
    });

    await prisma.warehouseLog.create({
      data: {
        tenantId: req.user.tenantId,
        warehouse,
        productName,
        color: itemColor,
        changeQty: parsedQty,
        action: 'fill',
        notes: notes || null,
        userName: req.user?.fullName || req.session?.user?.fullName || null
      }
    });

    const displayColor = itemColor !== 'oddiy' ? ` (${itemColor})` : '';
    res.json({ success: true, message: `${productName}${displayColor} — ${warehouse}ga ${qty} ta qo'shildi` });
  } catch (err) {
    console.error('[Warehouse FILL]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/transfer — Omborlararo ko'chirish ──
router.post('/transfer', requirePermission('warehouse.transfer'), async (req, res) => {
  try {
    let { fromWarehouse, toWarehouse, productName, color, notes } = req.body;
    fromWarehouse = normalizeWarehouseName(fromWarehouse);
    toWarehouse = normalizeWarehouseName(toWarehouse);
    // Miqdor AVVAL butun songa keltiriladi (ilgari xom satr tekshirilib,
    // keyin parseInt — raqam bo'lmagan qiymat NaN bilan 500 berardi)
    const qty = Number.isInteger(Number(req.body.qty)) ? Number(req.body.qty) : NaN;

    if (!fromWarehouse || !toWarehouse || !productName || !Number.isFinite(qty) || qty <= 0 || qty > 100000) {
      return res.status(400).json({ message: "Ombor, mahsulot va 1 dan katta butun miqdor majburiy" });
    }
    if (fromWarehouse === toWarehouse) {
      return res.status(400).json({ message: "Bir xil omborga ko'chirib bo'lmaydi" });
    }
    const itemColor = await variantFor(req, color);

    // Tranzaksiya: yechish ATOMIK (stock >= qty sharti bilan) — parallel ikki
    // ko'chirish qoldiqni manfiyga tushira olmaydi
    const displayColor = itemColor !== 'oddiy' ? ` (${itemColor})` : '';
    await prisma.$transaction(async (tx) => {
      const dec = await tx.warehouseStock.updateMany({
        where: { tenantId: req.user.tenantId, warehouse: fromWarehouse, productName, color: itemColor, stock: { gte: qty } },
        data: { stock: { decrement: qty } }
      });
      if (!dec.count) {
        const source = await tx.warehouseStock.findUnique({
          where: { tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse: fromWarehouse, productName, color: itemColor } },
          select: { stock: true }
        });
        const err = new Error(`${fromWarehouse}da yetarli zaxira yo'q (mavjud: ${source?.stock || 0} ta ${productName}${displayColor})`);
        err.status = 400; throw err;
      }
      await tx.warehouseStock.upsert({
        where: { tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse: toWarehouse, productName, color: itemColor } },
        update: { stock: { increment: qty } },
        create: { tenantId: req.user.tenantId, warehouse: toWarehouse, productName, color: itemColor, stock: qty }
      })
      await tx.warehouseLog.create({
        data: {
          tenantId: req.user.tenantId,
          warehouse: fromWarehouse,
          productName,
          color: itemColor,
          changeQty: -qty,
          action: 'transfer',
          notes: `${toWarehouse}ga ko'chirildi${notes ? '. ' + notes : ''}`,
          userName: req.user?.fullName || req.session?.user?.fullName || null
        }
      })
      await tx.warehouseLog.create({
        data: {
          tenantId: req.user.tenantId,
          warehouse: toWarehouse,
          productName,
          color: itemColor,
          changeQty: qty,
          action: 'transfer',
          notes: `${fromWarehouse}dan olindi${notes ? '. ' + notes : ''}`,
          userName: req.user?.fullName || req.session?.user?.fullName || null
        }
      })
    });

    res.json({ success: true, message: `${qty} ta ${productName}${displayColor} — ${fromWarehouse} → ${toWarehouse}` });
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ message: err.message });
    console.error('[Warehouse TRANSFER]', err);
    sendServerError(res, err);
  }
});

// ── GET /api/warehouse/logs — Tarix ──
const LOG_ACTIONS = ['fill', 'ship', 'return', 'transfer', 'adjust', 'writeoff', 'inventory'];

/** Tarix filtri — so'rov parametrlaridan Prisma `where` (tenant bilan). */
function logsWhere(req) {
  const where = { tenantId: req.user.tenantId };
  const { warehouse, productName, action, from, to } = req.query;
  if (warehouse && String(warehouse).trim()) where.warehouse = String(warehouse).trim().slice(0, 100);
  if (productName && String(productName).trim()) where.productName = { contains: String(productName).trim().slice(0, 100), mode: 'insensitive' };
  if (action && LOG_ACTIONS.includes(String(action))) where.action = String(action);
  const d = (v, endOfDay) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim());
    if (!m) return null;
    const dt = endOfDay ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(dt.getTime()) ? null : dt;
  };
  const fromDt = d(from, false), toDt = d(to, true);
  if (fromDt || toDt) where.createdAt = { ...(fromDt ? { gte: fromDt } : {}), ...(toDt ? { lte: toDt } : {}) };
  return where;
}

// GET /api/warehouse/logs?warehouse=&productName=&action=&from=&to=&page=1&limit=50
router.get('/logs', requireRole('admin', 'manager', 'operator'), async (req, res) => {
  try {
    const where = logsWhere(req);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const [total, logs] = await Promise.all([
      prisma.warehouseLog.count({ where }),
      prisma.warehouseLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit })
    ]);
    res.json({ logs, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (err) {
    console.error('[Warehouse LOGS]', err);
    sendServerError(res, err);
  }
});

// GET /api/warehouse/export.csv?scope=inventory|logs — Excel'da ochiladigan CSV (UTF-8 BOM, ';')
router.get('/export.csv', requireRole('admin', 'manager'), async (req, res) => {
  try {
    const scope = req.query.scope === 'logs' ? 'logs' : 'inventory';
    const cell = (v) => { const t = v === null || v === undefined ? '' : String(v); return /[;"\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const row = (arr) => arr.map(cell).join(';');
    const lines = [];
    if (scope === 'inventory') {
      const stocks = await prisma.warehouseStock.findMany({ where: { tenantId: req.user.tenantId }, orderBy: [{ productName: 'asc' }, { color: 'asc' }, { warehouse: 'asc' }] });
      lines.push(row(['Mahsulot', 'Variant', 'Ombor', 'Qoldiq', 'Yangilangan']));
      for (const s of stocks) lines.push(row([s.productName, s.color, s.warehouse, s.stock, s.updatedAt ? s.updatedAt.toISOString().slice(0, 19).replace('T', ' ') : '']));
    } else {
      const logs = await prisma.warehouseLog.findMany({ where: logsWhere(req), orderBy: { createdAt: 'desc' }, take: 5000 });
      const label = { fill: 'Kirim', ship: 'Sotuv', return: 'Qaytarish', transfer: "Ko'chirish", adjust: 'Tuzatish', writeoff: 'Hisobdan chiqarish', inventory: 'Inventarizatsiya' };
      lines.push(row(['Sana', 'Ombor', 'Mahsulot', 'Variant', 'Miqdor', 'Amal', 'Sdelka', 'Kim', 'Izoh']));
      for (const l of logs) lines.push(row([l.createdAt.toISOString().slice(0, 19).replace('T', ' '), l.warehouse, l.productName, l.color, l.changeQty, label[l.action] || l.action, l.dealId ? '#' + l.dealId : '', l.userName || '', l.notes || '']));
    }
    const fname = `ombor-${scope === 'logs' ? 'tarix' : 'qoldiq'}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.send('\uFEFF' + lines.join('\r\n'));
  } catch (err) {
    console.error('[Warehouse EXPORT]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/update-stock — Zaxirani tahrirlash (to'g'rilash) ──
router.post('/update-stock', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const { warehouse, productName, color, stock, notes } = req.body;
    const parsedStock = parseInt(stock);
    const userNote = (typeof notes === 'string' && notes.trim()) ? notes.trim().slice(0, 300) : '';
    if (!warehouse || !productName || isNaN(parsedStock) || parsedStock < 0) {
      return res.status(400).json({ message: "Ombor, mahsulot va to'g'ri zaxira miqdori majburiy" });
    }
    const itemColor = await variantFor(req, color);

    // 1. O'zgarishlar farqini hisoblash uchun joriy zaxirani olish (tarixga yozish uchun)
    const currentRecord = await prisma.warehouseStock.findUnique({
      where: { tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse, productName, color: itemColor } }
    });

    const oldStock = currentRecord ? currentRecord.stock : 0;
    const changeQty = parsedStock - oldStock;

    // Agar o'zgarish bo'lmasa, shunchaki javob qaytaramiz — LEKIN bu faqat
    // yozuv ALLAQACHON mavjud bo'lsa to'g'ri. Aks holda (currentRecord yo'q,
    // ya'ni yangi rang 0 zaxira bilan qo'shilyapti) changeQty ham 0 chiqib,
    // yozuv HECH QACHON yaratilmay qolardi — "zaxirasi tugagan" rang sifatida
    // ko'rsatib bo'lmasdi (sotuv formasida "tanlab bo'lmaydigan variant"
    // sifatida chiqishi uchun yozuv bazada bo'lishi shart).
    if (currentRecord && changeQty === 0) {
      return res.json({ success: true, message: "Zaxira o'zgarmadi" });
    }

    // 2. Yangi zaxirani saqlash
    await prisma.warehouseStock.upsert({
      where: { tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse, productName, color: itemColor } },
      update: { stock: parsedStock },
      create: { tenantId: req.user.tenantId, warehouse, productName, color: itemColor, stock: parsedStock }
    });

    // 3. Tarixga (logs) yozish
    await prisma.warehouseLog.create({
      data: {
        tenantId: req.user.tenantId,
        warehouse,
        productName,
        color: itemColor,
        changeQty: changeQty,
        // Qo'lda tuzatish — alohida amal turi (ilgari kamayish 'ship' deb
        // yozilardi va sotuv statistikasiga aralashib ketardi)
        action: 'adjust',
        notes: `Zaxira tahrirlandi: ${oldStock} -> ${parsedStock}${userNote ? '. ' + userNote : ''}`,
        userName: req.user?.fullName || req.session?.user?.fullName || null
      }
    });

    res.json({ success: true, message: "Zaxira yangilandi" });
  } catch (err) {
    console.error('[Warehouse UPDATE STOCK]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/rename-color — Rang (variant) nomini o'zgartirish ──
router.post('/rename-color', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const { productName, oldColor, newColor } = req.body;
    if (!productName || !oldColor || !newColor) {
      return res.status(400).json({ message: "Mahsulot nomi, eski rang va yangi rang kiritilishi shart" });
    }
    const cleanOldColor = oldColor.trim();
    const cleanNewColor = newColor.trim();

    if (cleanOldColor === cleanNewColor) {
      return res.json({ success: true, message: "Rang nomi o'zgarmadi" });
    }

    // 1. WarehouseStock yangilash (Tranzaksiya ichida xavfsiz bajarish)
    await prisma.$transaction(async (tx) => {
      // Barcha eski rangdagi zaxiralarni olamiz
      const oldStocks = await tx.warehouseStock.findMany({
        where: { productName, color: cleanOldColor, tenantId: req.user.tenantId }
      });

      for (const oldStock of oldStocks) {
        // Yangi rangdagi zaxira bor-yo'qligini tekshiramiz
        const existingNewStock = await tx.warehouseStock.findUnique({
          where: {
            tenantId_warehouse_productName_color: { tenantId: req.user.tenantId, warehouse: oldStock.warehouse,
              productName,
              color: cleanNewColor }
          }
        });

        if (existingNewStock) {
          // Agar yangi rangda zaxira allaqachon mavjud bo'lsa, zaxiralarni qo'shamiz
          await tx.warehouseStock.update({
            where: { id: existingNewStock.id },
            data: { stock: existingNewStock.stock + oldStock.stock }
          });
          // Eski yozuvni o'chiramiz
          await tx.warehouseStock.delete({
            where: { id: oldStock.id }
          });
        } else {
          // Agar mavjud bo'lmasa, shunchaki rang nomini o'zgartiramiz
          await tx.warehouseStock.update({
            where: { id: oldStock.id },
            data: { color: cleanNewColor }
          });
        }
      }

      // 2. Tegishli loglardagi rang nomini yangilash
      await tx.warehouseLog.updateMany({
        where: { productName, color: cleanOldColor, tenantId: req.user.tenantId },
        data: { color: cleanNewColor }
      });

      // 3. Tegishli sdelkalardagi rang nomini yangilash
      await tx.deal.updateMany({
        where: { productName, productColor: cleanOldColor, tenantId: req.user.tenantId },
        data: { productColor: cleanNewColor }
      });
    });

    res.json({ success: true, message: "Rang nomi muvaffaqiyatli o'zgartirildi" });
  } catch (err) {
    console.error('[Warehouse RENAME COLOR]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/delete-color — Rangni (variantni) butunlay o'chirish ──
router.post('/delete-color', requirePermission('warehouse.delete'), async (req, res) => {
  try {
    const { productName, color } = req.body;
    if (!productName || !color) {
      return res.status(400).json({ message: "Mahsulot nomi va rang kiritilishi shart" });
    }
    const cleanColor = color.trim();

    // WarehouseStock yozuvlarini o'chiramiz
    await prisma.warehouseStock.deleteMany({
      where: { productName, color: cleanColor, tenantId: req.user.tenantId }
    });

    res.json({ success: true, message: "Rang (variant) muvaffaqiyatli o'chirildi" });
  } catch (err) {
    console.error('[Warehouse DELETE COLOR]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/rename-product — Mahsulot nomini yangilash ──
router.post('/rename-product', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const { oldName, newName } = req.body;
    if (!oldName || !newName) {
      return res.status(400).json({ message: "Eski va yangi mahsulot nomlari majburiy" });
    }
    const cleanOld = oldName.trim();
    const cleanNew = newName.trim();

    if (cleanOld === cleanNew) {
      return res.json({ success: true, message: "Nom o'zgarmadi" });
    }

    await prisma.$transaction(async (tx) => {
      // 1. Update ProductCatalog if exists
      await tx.productCatalog.updateMany({
        where: { name: cleanOld, tenantId: req.user.tenantId },
        data: { name: cleanNew }
      });

      // 2. Update WarehouseStock
      await tx.warehouseStock.updateMany({
        where: { productName: cleanOld, tenantId: req.user.tenantId },
        data: { productName: cleanNew }
      });

      // 3. Update WarehouseLog
      await tx.warehouseLog.updateMany({
        where: { productName: cleanOld, tenantId: req.user.tenantId },
        data: { productName: cleanNew }
      });

      // 4. Update Deal
      await tx.deal.updateMany({
        where: { productName: cleanOld, tenantId: req.user.tenantId },
        data: { productName: cleanNew }
      });
    });

    res.json({ success: true, message: `Mahsulot nomi '${cleanOld}' -> '${cleanNew}'ga yangilandi` });
  } catch (err) {
    console.error('[Warehouse RENAME PRODUCT]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/delete-product — Mahsulotni butunlay o'chirish ──
router.post('/delete-product', requirePermission('warehouse.delete'), async (req, res) => {
  try {
    const { productName } = req.body;
    if (!productName) {
      return res.status(400).json({ message: "Mahsulot nomi majburiy" });
    }
    const cleanName = productName.trim();

    await prisma.$transaction(async (tx) => {
      await tx.warehouseStock.deleteMany({
        where: { productName: cleanName, tenantId: req.user.tenantId }
      });
      await tx.productCatalog.deleteMany({
        where: { name: cleanName, tenantId: req.user.tenantId }
      });
    });

    res.json({ success: true, message: `'${cleanName}' mahsuloti va zaxirasi ombordan o'chirildi` });
  } catch (err) {
    console.error('[Warehouse DELETE PRODUCT]', err);
    sendServerError(res, err);
  }
});

// ── POST /api/warehouse/writeoff — Hisobdan chiqarish (brak, yo'qolgan, muddati o'tgan) ──
const WRITEOFF_REASONS = ['Brak', "Yo'qolgan", "Muddati o'tgan", "Shikastlangan", "O'z ehtiyoji", 'Boshqa'];
router.post('/writeoff', requirePermission('warehouse.edit'), async (req, res) => {
  try {
    const warehouse = normalizeWarehouseName(req.body.warehouse);
    const productName = typeof req.body.productName === 'string' ? req.body.productName.trim() : '';
    const qty = Number(req.body.qty);
    const reason = WRITEOFF_REASONS.includes(req.body.reason) ? req.body.reason : 'Boshqa';
    const notes = typeof req.body.notes === 'string' ? req.body.notes.trim().slice(0, 300) : '';
    if (!warehouse || !productName || !Number.isInteger(qty) || qty <= 0 || qty > 1000000) {
      return res.status(400).json({ message: "Ombor, mahsulot va musbat butun miqdor majburiy" });
    }
    const color = await variantFor(req, req.body.color);
    const tenantId = req.user.tenantId;
    await prisma.$transaction(async (tx) => {
      // Atomik: qoldiq yetarli bo'lsagina kamayadi (manfiyga tushmaydi)
      const dec = await tx.warehouseStock.updateMany({
        where: { tenantId, warehouse, productName, color, stock: { gte: qty } },
        data: { stock: { decrement: qty } }
      });
      if (!dec.count) {
        const row = await tx.warehouseStock.findUnique({ where: { tenantId_warehouse_productName_color: { tenantId, warehouse, productName, color } }, select: { stock: true } });
        const e = new Error(`${warehouse}da yetarli qoldiq yo'q (mavjud: ${(row && row.stock) || 0})`); e.status = 400; throw e;
      }
      await tx.warehouseLog.create({
        data: { tenantId, warehouse, productName, color, changeQty: -qty, action: 'writeoff',
          notes: (reason + (notes ? ': ' + notes : '')).slice(0, 500), userName: req.user?.fullName || null }
      });
    });
    res.json({ success: true, message: `${qty} ${productName} hisobdan chiqarildi (${reason})` });
  } catch (err) {
    if (err && err.status === 400) return res.status(400).json({ message: err.message });
    console.error('[Warehouse WRITEOFF]', err);
    sendServerError(res, err);
  }
});

// ── GET /api/warehouse/variant-summary — omborda qaysi variant qiymatlari bor ──
// (Sozlash oynasi rejim almashtirishdan oldin ko'rsatadi)
router.get('/variant-summary', requireRole('admin'), async (req, res) => {
  try { res.json(await warehouseVariants.summary(req.user.tenantId)); }
  catch (err) { sendServerError(res, err); }
});

// ── INVENTARIZATSIYA (sanoq hujjatlari) — src/services/stockCount.js ──
function countErr(res, err) {
  if (err instanceof stockCount.CountError) return res.status(err.status).json({ message: err.message });
  console.error('[Warehouse COUNT]', err);
  return sendServerError(res, err);
}
router.get('/counts', async (req, res) => {
  try { res.json({ counts: await stockCount.list(req.user.tenantId) }); } catch (err) { countErr(res, err); }
});
router.get('/counts/:id', async (req, res) => {
  try { res.json(await stockCount.get(req.user.tenantId, req.params.id)); } catch (err) { countErr(res, err); }
});
router.post('/counts', requirePermission('warehouse.inventory'), async (req, res) => {
  try {
    const c = await stockCount.create({ tenantId: req.user.tenantId, warehouse: req.body.warehouse, notes: req.body.notes, user: req.user });
    res.status(201).json(c);
  } catch (err) { countErr(res, err); }
});
router.patch('/counts/:id', requirePermission('warehouse.inventory'), async (req, res) => {
  try {
    res.json(await stockCount.save({ tenantId: req.user.tenantId, id: req.params.id, items: req.body.items, notes: req.body.notes }));
  } catch (err) { countErr(res, err); }
});
router.post('/counts/:id/apply', requirePermission('warehouse.inventory'), async (req, res) => {
  try {
    const out = await stockCount.apply({ tenantId: req.user.tenantId, id: req.params.id, user: req.user });
    res.json({ success: true, count: out.count, changed: out.changed });
  } catch (err) { countErr(res, err); }
});
router.delete('/counts/:id', requirePermission('warehouse.inventory'), async (req, res) => {
  try { await stockCount.remove(req.user.tenantId, req.params.id); res.json({ success: true }); } catch (err) { countErr(res, err); }
});

module.exports = router;
