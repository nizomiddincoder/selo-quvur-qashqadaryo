const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { processUploadedFile } = require('../services/oneCExchange');
const { rateLimiter } = require('../middleware/security');

/**
 * 1C:Enterprise "Обмен с сайтом" (CommerceML 2) webhook.
 *
 * Boshqa integratsiyalar (Instagram/Telegram/Yuboraman) bilan bir xil
 * naqsh: tashkilot URL'dagi :token orqali aniqlanadi
 * (Tenant.webhookToken). 1C administratori shu manzilni "Настройка
 * обмена с сайтом" bo'limiga kiritadi, boshqa hech qanday sozlash
 * shart emas.
 */
async function resolveTenantByToken(token) {
  if (!token) return null;
  try {
    return await prisma.tenant.findUnique({ where: { webhookToken: token } });
  } catch (e) {
    return null;
  }
}

// Ushbu marshrutga faqat shu yerda, katta hajmdagi XML fayllarni qabul
// qilish uchun xom (raw) matn parser qo'shamiz — global JSON parserga
// tegmaymiz (u boshqa content-type'lar bilan ishlaydi).
const rawTextParser = express.text({ type: '*/*', limit: '25mb' });

// Token bo'yicha emas, IP bo'yicha cheklov: 1C almashinuvi daqiqada bir
// necha so'rov yuboradi — 60/daqiqa bemalol yetadi, ommaviy DoS'ga esa yo'q.
router.all('/:token', rateLimiter(60, 60000), rawTextParser, async (req, res) => {
  // CommerceML protokoli — oddiy matn (HTML sifatida talqin qilinmasin)
  res.type('text/plain; charset=utf-8');
  const tenant = await resolveTenantByToken(req.params.token);
  if (!tenant) {
    return res.status(401).send('failure\nUnknown or invalid token');
  }
  const tenantId = tenant.id;

  const type = req.query.type;
  const mode = req.query.mode;

  if (type !== 'catalog') {
    // Faqat "Каталог" (mahsulot/qoldiq) almashinuvi qo'llab-quvvatlanadi —
    // "sale" (buyurtmalarni 1C'ga qaytarish) hozircha yo'q, chunki
    // integratsiya bir tomonlama (1C -> CRM) bo'lishi kerak deb kelishilgan.
    return res.status(400).send('failure\nUnsupported exchange type');
  }

  try {
    switch (mode) {
      case 'checkauth': {
        // Haqiqiy sessiya boshqaruvi shart emas — tashkilot allaqachon
        // URL'dagi token orqali aniqlangan. 1C shunchaki "success" dan
        // keyingi qatorlarni cookie nomi/qiymati deb qabul qiladi.
        return res.send('success\nSELO_1C\n' + tenant.webhookToken);
      }

      case 'init': {
        // zip=no — hajm cheklovi ostida bo'lsa (kichik-o'rta biznes
        // kataloglari uchun yetarli), 1C faylni siqmasdan yuboradi —
        // bu bizning tomonimizda arxivni ochish (unzip) shart
        // emasligini anglatadi.
        return res.send('zip=no\nfile_limit=20971520');
      }

      case 'file': {
        const filename = req.query.filename || 'import.xml';
        const content = typeof req.body === 'string' ? req.body : '';
        if (!content) {
          return res.status(400).send('failure\nEmpty file body');
        }
        // 1C fayl yuklangach darhol qayta ishlaymiz (keyingi "import"
        // so'rovini shunchaki tasdiqlash sifatida ko'ramiz) — alohida
        // vaqtinchalik fayl saqlashning hojati yo'q.
        const result = await processUploadedFile(tenantId, filename, content);
        console.log(`[1C Exchange] Tenant ${tenantId}: ${filename} qayta ishlandi —`, JSON.stringify(result));
        return res.send('success');
      }

      case 'import': {
        // Fayl "file" bosqichida allaqachon qayta ishlangan — bu shunchaki
        // 1C'ga "tugadi" deb tasdiqlash.
        return res.send('success');
      }

      default:
        return res.status(400).send('failure\nUnknown mode');
    }
  } catch (err) {
    console.error('[1C Exchange Error]', err);
    // Ichki xato matni (SQL, fayl yo'li) tashqariga qaytarilmaydi
    return res.status(500).send('failure\nInternal error');
  }
});

module.exports = router;
