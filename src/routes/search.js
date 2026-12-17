const express = require('express')
const prisma = require('../config/database')
const { protect } = require('../middleware/auth')
const { dealOwnershipWhere } = require('../utils/dealAccess')

const router = express.Router()

router.use(protect)

// Global search API (/api/search?q=...)
router.get('/', async (req, res, next) => {
  try {
    const rawQ = (req.query.q || '').trim();

    if (!rawQ || rawQ.length < 2) {
      return res.json({ clients: [], deals: [], totalCount: 0 });
    }

    const q = rawQ.replace(/^#/, ''); // Strip leading # for ID search
    const cleanDigits = rawQ.replace(/\D/g, ''); // Extract only digits for phone search

    const possibleId = parseInt(q, 10);
    const isNum = !isNaN(possibleId) && String(possibleId) === q;

    const isPostgres = process.env.DATABASE_URL && (process.env.DATABASE_URL.startsWith('postgres://') || process.env.DATABASE_URL.startsWith('postgresql://'));
    const mode = isPostgres ? 'insensitive' : undefined;

    // Search conditions for Deals
    // DIQQAT: Deal modelida city/clientName/clientPhone ustunlari YO'Q —
    // ular mijoz (Client) yozuvida. Ilgari bu maydonlar shu yerda ishlatilib,
    // baza xatosini avtomatik "davolash" o'ramigina qidiruvni saqlab turardi.
    // Endi to'g'ridan-to'g'ri Client bo'yicha qidiriladi.
    const dealOrConditions = [
      { productName: { contains: q, mode } },
      { notes: { contains: q, mode } },
      { client: { name: { contains: q, mode } } },
      { client: { city: { contains: q, mode } } },
      { client: { phone: { contains: q, mode } } },
      { client: { phone2: { contains: q, mode } } }
    ];

    if (isNum && possibleId > 0) {
      dealOrConditions.push({ id: possibleId });
    }

    if (cleanDigits.length >= 3) {
      dealOrConditions.push({ client: { phone: { contains: cleanDigits, mode } } });
      dealOrConditions.push({ client: { phone2: { contains: cleanDigits, mode } } });
    }

    // Search conditions for Clients
    const clientOrConditions = [
      { name: { contains: q, mode } },
      { phone: { contains: q, mode } },
      { phone2: { contains: q, mode } },
      { city: { contains: q, mode } },
      { email: { contains: q, mode } }
    ];

    if (cleanDigits.length >= 3) {
      clientOrConditions.push({ phone: { contains: cleanDigits, mode } });
      clientOrConditions.push({ phone2: { contains: cleanDigits, mode } });
    }

    const tenantId = req.user.tenantId;
    // F-05: manager/operator faqat o'ziga tegishli sdelkalarni ko'radi
    // (sdelka egaligi qoidasi — utils/dealAccess.js).
    const ownership = dealOwnershipWhere(req.user);
    const dealWhere = { tenantId, AND: [{ OR: dealOrConditions }] };
    if (ownership) dealWhere.AND.push(ownership);
    const [deals, clients] = await Promise.all([
      prisma.deal.findMany({
        where: dealWhere,
        include: {
          client: { select: { id: true, name: true, phone: true, phone2: true, city: true } },
          stage: { select: { id: true, name: true, color: true } }
        },
        orderBy: { updatedAt: 'desc' },
        take: 20
      }),
      prisma.client.findMany({
        // Mijozlar ro'yxati va kartochka bilan bir xil egalik qoidasi
        where: ownership
          ? { tenantId, AND: [{ OR: clientOrConditions }, { OR: [{ ownerId: req.user.id }, { deals: { some: ownership } }] }] }
          : { tenantId, OR: clientOrConditions },
        include: {
          // Faqat soni ishlatiladi; begona sdelka nomi/summasi qaytarilmaydi.
          deals: { where: ownership || undefined, select: { id: true } }
        },
        take: 10
      })
    ]);

    const formattedDeals = deals.map(d => ({
      id: d.id,
      dealNumber: `#${d.id}`,
      title: d.productName || 'Sdelka',
      productName: d.productName || '',
      amount: d.amount || 0,
      clientName: d.client?.name || 'Mijoz',
      clientPhone: d.client?.phone || '',
      clientPhone2: d.client?.phone2 || '',
      city: d.client?.city || '',
      stageName: d.stage?.name || 'Bosqichsiz',
      stageColor: d.stage?.color || '#007AFF',
      updatedAt: d.updatedAt
    }));

    const formattedClients = clients.map(c => ({
      id: c.id,
      name: c.name || 'Mijoz',
      phone: c.phone || '',
      phone2: c.phone2 || '',
      city: c.city || '',
      dealCount: c.deals ? c.deals.length : 0
    }));

    res.json({
      deals: formattedDeals,
      clients: formattedClients,
      totalCount: formattedDeals.length + formattedClients.length
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router
