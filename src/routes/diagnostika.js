/**
 * DIAGNOSTIKA — tizim salomatligi
 * ═══════════════════════════════════════════════════════════════
 * "Hisob noto'g'ri chiqyapti" degan shikoyat kelganda birinchi shu
 * yerga qaraladi: raqamlar bazaga mos keladimi, ma'lumotda buzilish
 * bormi, oxirgi kunda qanday xatolar bo'lgan.
 *
 * Faqat admin uchun.
 */

const express = require('express');
const prisma = require('../config/database');
const { protect, requireRole } = require('../middleware/auth');
const integrity = require('../services/integrity');
const errorLog = require('../services/errorLog');

const router = express.Router();
router.use(protect);
router.use(requireRole('admin'));

/** Umumiy holat — sahifa shu bitta so'rov bilan to'ladi. */
router.get('/', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const boshlandi = Date.now();

    // Tahlil raqamlarini o'z API'imizdan emas, to'g'ridan-to'g'ri
    // hisoblovchi funksiyadan olamiz — sessiya/HTTP oralig'isiz.
    let kpis = null;
    try {
      const kpiModule = require('./dashboard');
      kpis = kpiModule.hisoblaKpi ? await kpiModule.hisoblaKpi(req) : null;
    } catch (e) { /* pastda HTTP orqali olinadi */ }

    // Modul eksport qilmasa — ichki so'rov bilan olamiz
    if (!kpis) {
      // SECURITY: o'zimizga (loopback) — Host sarlavhasiga emas. Ilgari
      // soxta Host bilan admin cookie'si begona serverga yuborilardi.
      const base = 'http://127.0.0.1:' + (process.env.PORT || 3000);
      const r = await fetch(base + '/api/dashboard/kpis', {
        headers: { Cookie: req.headers.cookie || '' }
      }).catch(() => null);
      if (r && r.ok) kpis = await r.json().catch(() => null);
    }

    const tekshiruv = kpis
      ? await integrity.toliqTekshiruv(tenantId, kpis)
      : { umumiy: 'ogohlantirish', xato: 0, ogohlantirish: 1, jami: 1,
          moliya: [{ holat: 'ogohlantirish', sarlavha: 'Tahlil raqamlari',
                     izoh: 'KPI ma\'lumotini olib bo\'lmadi — Tahlil bo\'limini ochib ko\'ring' }],
          malumot: await integrity.malumotTekshiruvi(tenantId) };

    // Baza holati
    let bazaHolati = { ulangan: false, javobVaqti: null, versiya: null };
    try {
      const t0 = Date.now();
      const [v] = await prisma.$queryRawUnsafe('SELECT version() AS v');
      bazaHolati = {
        ulangan: true,
        javobVaqti: Date.now() - t0,
        versiya: String(v.v || '').split(',')[0]
      };
    } catch (e) { bazaHolati.xato = e.message.slice(0, 120); }

    // Ma'lumot hajmi
    const [sdelka, mijoz, xarajat, vazifa, xodim] = await Promise.all([
      prisma.deal.count({ where: { tenantId } }),
      prisma.client.count({ where: { tenantId } }),
      prisma.expense.count({ where: { tenantId } }).catch(() => 0),
      prisma.task.count({ where: { tenantId } }),
      prisma.user.count({ where: { tenantId } })
    ]);

    const xatolar = await errorLog.xatoStatistikasi(tenantId);
    // Demo (ko'p kompaniyali) nusxada tarif konfiguratsiyasi yo'q.
    let tarifNomi = 'To\'liq';
    try { tarifNomi = require('../config/edition').labelFor(req.tenant); } catch (e) {}

    res.json({
      tarif: tarifNomi,
      vaqt: new Date().toISOString(),
      tekshiruvVaqti: Date.now() - boshlandi,
      umumiy: tekshiruv.umumiy,
      hisob: { xato: tekshiruv.xato, ogohlantirish: tekshiruv.ogohlantirish, jami: tekshiruv.jami },
      moliya: tekshiruv.moliya,
      malumot: tekshiruv.malumot,
      baza: bazaHolati,
      hajm: { sdelka, mijoz, xarajat, vazifa, xodim },
      xatolar,
      tizim: {
        ishlashVaqti: Math.floor(process.uptime()),
        xotira: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + ' MB',
        node: process.version
      }
    });
  } catch (e) { next(e); }
});

/** Oxirgi xatolar ro'yxati. */
router.get('/xatolar', async (req, res, next) => {
  try {
    res.json(await errorLog.oxirgiXatolar(req.user.tenantId, req.query.limit));
  } catch (e) { next(e); }
});

/** Avtomatik tuzatish — faqat aniq va xavfsiz amallar. */
router.post('/tuzat', async (req, res, next) => {
  try {
    const bajarildi = await integrity.avtomatikTuzatish(req.user.tenantId);
    res.json({
      message: bajarildi.length ? `${bajarildi.length} ta tuzatish bajarildi` : 'Tuzatishga muhtoj narsa topilmadi',
      bajarildi
    });
  } catch (e) { next(e); }
});

/**
 * ZAXIRA — barcha ma'lumotni JSON sifatida yuklab olish.
 * Force-majeure (baza yo'qolishi, noto'g'ri o'chirish) uchun.
 */
router.get('/zaxira', async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const w = { where: { tenantId } };
    const [tenant, users, pipelines, stages, clients, deals, installments,
           expenses, tasks, catalog, stock, drivers, settings] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId } }).catch(() => null),
      prisma.user.findMany({ ...w, select: { id: true, email: true, fullName: true, role: true, isActive: true, allowedSections: true } }),
      prisma.pipeline.findMany(w),
      prisma.pipelineStage.findMany(w),
      prisma.client.findMany(w),
      prisma.deal.findMany(w),
      prisma.installment.findMany(w).catch(() => []),
      prisma.expense.findMany(w).catch(() => []),
      prisma.task.findMany(w),
      prisma.productCatalog.findMany(w).catch(() => []),
      prisma.warehouseStock.findMany(w).catch(() => []),
      prisma.shopir.findMany(w).catch(() => []),
      prisma.companySettings.findFirst(w)
    ]);

    // Sirlar zaxiraga tushmasin — parol xeshlari va API kalitlari olib tashlanadi.
    const tozaSozlama = settings ? { ...settings } : null;
    if (tozaSozlama) {
      for (const k of Object.keys(tozaSozlama)) {
        // Barcha sir maydonlari: *Key (aiGeminiKey, wazzupApiKey...), *Secret,
        // *Token, *Hash (telegramApiHash), parol va sessiya satrlari
        if (/(Key|Secret|Token|Hash|Password|SessionString)$/i.test(k)) tozaSozlama[k] = null;
      }
    }

    // Tenant qatoridagi sirlar ham zaxiraga tushmasin (webhook token, xom sozlamalar)
    const tozaTenant = tenant ? { ...tenant, webhookToken: null, settings: null } : null;

    const nom = `selo-zaxira-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${nom}"`);
    res.send(JSON.stringify({
      yaratilgan: new Date().toISOString(),
      tarif: (function () { try { return require('../config/edition').labelFor(req.tenant); } catch (e) { return 'To\'liq'; } })(),
      tenant: tozaTenant, users, pipelines, stages, clients, deals, installments,
      expenses, tasks, catalog, stock, drivers, settings: tozaSozlama
    }, null, 2));
  } catch (e) { next(e); }
});

module.exports = router;
