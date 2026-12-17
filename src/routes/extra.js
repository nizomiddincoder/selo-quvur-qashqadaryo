const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole, requirePermission, requireSection } = require('../middleware/auth')
const router = express.Router();

router.use(protect);
router.use(requireRole('admin', 'manager'));
// Bo'lim darajasidagi ruxsat — admin "Tezkor Hub" (extras) bo'limini
// muayyan menejer uchun sozlamalarda yopgan bo'lsa, bu yerda ham hisobga
// olinadi (ilgari faqat sidebar'dan yashirilardi).
router.use(requireSection('extras'));

// ── DRIVERS (SHOPIRLAR) CRUD ──

// Get all drivers
router.get('/drivers', async (req, res, next) => {
  try {
    const drivers = await prisma.shopir.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: 'asc' }
    });
    res.json(drivers);
  } catch (error) { next(error); }
});

// Create driver
// Jadval interfeysi bo'sh qator qo'shib, keyin har bir katakni alohida
// tahrirlaydi — shuning uchun tanasiz so'rov ham to'g'ri ishlaydi. Lekin
// ilgari so'rov tanasi UMUMAN o'qilmasdi: to'liq ma'lumot yuborilsa ham
// baribir bo'sh "Yangi Shopir" yozuvi yaratilar, yuborilgan ism, telefon
// va narx jimgina yo'qolardi (Excel import yoki tashqi integratsiya
// uchun ham shu muammo edi). Endi berilgan qiymatlar hurmat qilinadi.
router.post('/drivers', requirePermission('extras.create'), async (req, res, next) => {
  try {
    const { name, phone, region, price, travelCost, notes } = req.body || {};
    const driver = await prisma.shopir.create({
      data: {
        tenantId: req.user.tenantId,
        name: (name && String(name).trim()) || "Yangi Shopir",
        phone: phone !== undefined && phone !== null ? String(phone) : "",
        region: region !== undefined && region !== null ? String(region) : "",
        price: Number(price) || 0,
        travelCost: Number(travelCost) || 0,
        notes: notes !== undefined && notes !== null ? String(notes) : ""
      }
    });
    res.status(201).json(driver);
  } catch (error) { next(error); }
});

// Update driver fields
router.patch('/drivers/:id', requirePermission('extras.edit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const existing = await prisma.shopir.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Shopir topilmadi' });

    const { name, phone, region, price, travelCost, notes } = req.body;

    const data = {};
    if (name !== undefined) data.name = name;
    if (phone !== undefined) data.phone = phone;
    if (region !== undefined) data.region = region;
    if (price !== undefined) data.price = Number(price) || 0;
    if (travelCost !== undefined) data.travelCost = Number(travelCost) || 0;
    if (notes !== undefined) data.notes = notes;

    const driver = await prisma.shopir.update({
      where: { id },
      data
    });
    res.json(driver);
  } catch (error) { next(error); }
});

// Delete driver
router.delete('/drivers/:id', requirePermission('extras.delete'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const existing = await prisma.shopir.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Shopir topilmadi' });
    await prisma.shopir.delete({ where: { id } });
    res.json({ message: 'Shopir o\'chirildi' });
  } catch (error) { next(error); }
});


// ── BRANCHES (ISHONCH FILIALLARI) CRUD ──

// Get all branches
router.get('/branches', async (req, res, next) => {
  try {
    const branches = await prisma.ishonchFilial.findMany({
      where: { tenantId: req.user.tenantId },
      orderBy: { createdAt: 'asc' }
    });
    res.json(branches);
  } catch (error) { next(error); }
});

// Create branch — POST /drivers dagi bilan bir xil mantiq: so'rov tanasi
// berilsa ishlatiladi, berilmasa bo'sh qator yaratiladi.
router.post('/branches', requirePermission('extras.create'), async (req, res, next) => {
  try {
    const { name, phone, region, price, travelCost, notes } = req.body || {};
    const branch = await prisma.ishonchFilial.create({
      data: {
        tenantId: req.user.tenantId,
        name: (name && String(name).trim()) || "Yangi Filial",
        phone: phone !== undefined && phone !== null ? String(phone) : "",
        region: region !== undefined && region !== null ? String(region) : "",
        price: Number(price) || 0,
        travelCost: Number(travelCost) || 0,
        notes: notes !== undefined && notes !== null ? String(notes) : ""
      }
    });
    res.status(201).json(branch);
  } catch (error) { next(error); }
});

// Update branch fields
router.patch('/branches/:id', requirePermission('extras.edit'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const existing = await prisma.ishonchFilial.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Filial topilmadi' });

    const { name, phone, region, price, travelCost, notes } = req.body;

    const data = {};
    if (name !== undefined) data.name = name;
    if (phone !== undefined) data.phone = phone;
    if (region !== undefined) data.region = region;
    if (price !== undefined) data.price = Number(price) || 0;
    if (travelCost !== undefined) data.travelCost = Number(travelCost) || 0;
    if (notes !== undefined) data.notes = notes;

    const branch = await prisma.ishonchFilial.update({
      where: { id },
      data
    });
    res.json(branch);
  } catch (error) { next(error); }
});

// Delete branch
router.delete('/branches/:id', requirePermission('extras.delete'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const existing = await prisma.ishonchFilial.findFirst({ where: { id, tenantId: req.user.tenantId } });
    if (!existing) return res.status(404).json({ message: 'Filial topilmadi' });
    await prisma.ishonchFilial.delete({ where: { id } });
    res.json({ message: 'Filial o\'chirildi' });
  } catch (error) { next(error); }
});

module.exports = router;
