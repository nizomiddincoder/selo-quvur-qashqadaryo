const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole, requirePermission, hasPermission } = require('../middleware/auth')
const { isWonDeal } = require('../utils/dealStatus');

const router = express.Router();
router.use(protect);

// SECURITY: this route had no role gate at all beyond being logged in —
// any operator could create/edit/delete cost-price entries via the API
// directly (the UI hides the buttons for non-admins, but that's not
// authorization). Catalog prices feed the admin-only "Tan narx"/"Sof foyda"
// KPIs, so writes are restricted to admin; GET stays open to every role —
// warehouse.js, deals.js and nasiya.js's product dropdowns all read it
// regardless of who's logged in, and the list itself isn't sensitive.
const requireCatalogAdmin = requireRole('admin');

// GET /api/product-catalog
// Returns each catalog product with two computed, read-only fields:
//   soldCount — how many WON deals used this exact product name (matches the
//               dashboard's own "Tan narx" / net-profit methodology, which
//               only counts costPrice on won deals — see routes/dashboard.js)
//   totalCost — soldCount * price, i.e. this product's total contribution to
//               "Jami mahsulot tannarxi" if every one of those deals had its
//               costPrice set from this catalog entry.
// Deal.productName is free text (not a foreign key to this catalog), so the
// match is done case/whitespace-insensitively in JS rather than in SQL —
// simplest thing that works correctly across both SQLite (dev) and Postgres
// (prod), and the catalog is small enough that this costs one extra query.
router.get('/', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const [products, wonDeals] = await Promise.all([
      prisma.productCatalog.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } }),
      // MUHIM: bu yerda ilgari faqat `status: 'won'` ishlatilardi, Tahlil
      // bo'limi esa bosqich nomi bo'yicha ham yutilgan deb hisoblardi
      // (Nasiya Desco / Ishonch / Baraka / Mahsulot shopirda ...). Shuning
      // uchun bu sahifadagi "Jami tannarx" Tahlil bo'limidagi "Tan narx"
      // KPI'si bilan hech qachon mos kelmasdi. Endi ikkalasi ham
      // utils/dealStatus.js dagi bitta ta'rifdan foydalanadi.
      prisma.deal.findMany({
        where: { tenantId },
        select: { productName: true, quantity: true, status: true, stage: { select: { isWon: true } } }
      })
    ]);

    const soldCounts = {};
    for (const d of wonDeals.filter(isWonDeal)) {
      const key = (d.productName || '').trim().toLowerCase();
      if (key) soldCounts[key] = (soldCounts[key] || 0) + (d.quantity > 0 ? d.quantity : 1);   // dona (F-10)
    }

    // Tan narx — faqat "Mahsulot katalogi va tan narx" ruxsati borlarga
    // (ilgari har qanday kirgan foydalanuvchiga price/totalCost qaytardi)
    const canSeeCost = hasPermission(req.user, 'warehouse.catalog');
    const withStats = products.map(p => {
      const soldCount = soldCounts[(p.name || '').trim().toLowerCase()] || 0;
      const row = { ...p, soldCount, totalCost: soldCount * (p.price || 0) };
      if (!canSeeCost) { row.price = null; row.totalCost = null; }
      return row;
    });

    res.json(withStats);
  } catch (error) { next(error); }
});

// POST /api/product-catalog
router.post('/', requirePermission('warehouse.catalog'), async (req, res, next) => {
  try {
    const { name, price, notes } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ message: "Mahsulot nomi kerak" });
    const product = await prisma.productCatalog.create({
      data: {
        name: name.trim(),
        price: Number(price) || 0,
        notes: notes || null,
        tenantId: req.user.tenantId
      }
    });
    res.status(201).json({ ...product, soldCount: 0, totalCost: 0 });
  } catch (error) { next(error); }
});

// PATCH /api/product-catalog/:id — was missing entirely: the UI could only
// create or delete a catalog entry, so fixing a mistyped cost price meant
// deleting the row (losing its sold-count history context) and re-adding it.
router.patch('/:id', requirePermission('warehouse.catalog'), async (req, res, next) => {
  try {
    const existing = await prisma.productCatalog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Mahsulot topilmadi' });

    const { name, price, notes } = req.body;
    const data = {};
    if (name !== undefined) {
      if (!name.trim()) return res.status(400).json({ message: "Mahsulot nomi bo'sh bo'lishi mumkin emas" });
      data.name = name.trim();
    }
    if (price !== undefined) data.price = Number(price) || 0;
    if (notes !== undefined) data.notes = notes || null;

    const product = await prisma.productCatalog.update({ where: { id: existing.id }, data });
    res.json(product);
  } catch (error) { next(error); }
});

// DELETE /api/product-catalog/:id
router.delete('/:id', requirePermission('warehouse.catalog'), async (req, res, next) => {
  try {
    const existing = await prisma.productCatalog.findFirst({ where: { id: Number(req.params.id), tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ success: false, message: 'Mahsulot topilmadi' });
    await prisma.productCatalog.delete({
      where: { id: Number(req.params.id) }
    });
    res.json({ success: true });
  } catch (error) { next(error); }
});

module.exports = router;
