const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');

let jobIntervals = [];

// Automatic Static Uploads Storage Cleanup (Older than 15 days)
async function runUploadsCleanup() {
  const uploadsDir = require('../config/persistentDir').UPLOADS_DIR;
  if (!fs.existsSync(uploadsDir)) return;

  // Chat xabarlariga biriktirilgan fayllar O'CHIRILMAYDI (audit I-11): ilgari
  // 15 kundan keyin o'chirilib, Instagram/Telegram tarixida buzilgan rasm qolardi.
  const saqlanadi = new Set();
  try {
    const [ig, tg] = await Promise.all([
      prisma.instagramMessage.findMany({ where: { attachmentUrl: { startsWith: '/uploads/' } }, select: { attachmentUrl: true } }),
      prisma.telegramMessage.findMany({ where: { attachmentUrl: { startsWith: '/uploads/' } }, select: { attachmentUrl: true } })
    ]);
    for (const m of ig.concat(tg)) saqlanadi.add(path.basename(m.attachmentUrl));
  } catch (e) { console.warn('[Cleanup] Biriktirilgan fayllar ro\'yxati olinmadi, tozalash o\'tkazib yuborildi:', e.message); return; }

  fs.readdir(uploadsDir, (err, files) => {
    if (err) {
      console.error('[Cleanup] Directory read error:', err.message);
      return;
    }

    const now = Date.now();
    const maxAge = 15 * 24 * 60 * 60 * 1000; // 15 days

    files.forEach(file => {
      if (file.startsWith('.')) return; // Skip dotfiles
      if (saqlanadi.has(file)) return;  // chat xabariga biriktirilgan
      const filePath = path.join(uploadsDir, file);
      fs.stat(filePath, (err, stats) => {
        // Faqat chat media fayllari (papkalar, masalan uploads/tasks — vazifa
        // ilovalari — tozalanmaydi: ular vazifa o'chirilganda o'chiriladi)
        if (err || !stats.isFile()) return;
        if (now - stats.mtimeMs > maxAge) {
          fs.unlink(filePath, (err) => {
            if (err) console.error(`[Cleanup] Failed to delete expired file ${file}:`, err.message);
            else console.log(`[Cleanup] Deleted expired temporary file: ${file}`);
          });
        }
      });
    });
  });
}

// Automatic Wazzup CRM Webhook and Users Sync
// Wazzup24 bilan sinxronlash — HAR KOMPANIYA UCHUN O'Z kaliti va O'Z
// webhook tokeni bilan.
// BUG FIX (ilgari): (1) webhook tokensiz "/api/instagram/webhook" manziliga
// qayta yozilardi — server uni 401 bilan rad etadi, ya'ni admin to'g'ri
// sozlagan ulanish har 12 soatda buzilardi va kiruvchi xabarlar CRM'ga
// tushmay qolardi; (2) APP_URL bo'lmasa "selo.up.railway.app" (boshqa
// sayt!) ro'yxatdan o'tkazilardi; (3) BARCHA kompaniyalarning xodimlari
// bitta Wazzup akkauntiga yuborilardi; (4) sozlama bo'lmasa kodga yozilgan
// Instagram Page ID bilan yangi qator yaratilardi.
async function syncWazzupUsers() {
  try {
    const baseUrl = (process.env.PUBLIC_BASE_URL || process.env.APP_URL || '').replace(/\/+$/, '');
    const rows = await prisma.companySettings.findMany({
      where: { wazzupApiKey: { not: null } },
      select: { tenantId: true, wazzupApiKey: true }
    }).catch(() => []);
    // Eski bitta-kompaniyali o'rnatish: kalit faqat env'da bo'lsa — tenant 1
    if (!rows.length && process.env.WAZZUP_API_KEY) rows.push({ tenantId: 1, wazzupApiKey: process.env.WAZZUP_API_KEY });

    for (const row of rows) {
      const apiKey = (row.wazzupApiKey || '').trim();
      if (!apiKey) continue;
      const tenant = await prisma.tenant.findUnique({ where: { id: row.tenantId }, select: { webhookToken: true } }).catch(() => null);

      // 1. Webhook — faqat ommaviy manzil ma'lum bo'lsa va tokenli URL bilan
      if (baseUrl && tenant && tenant.webhookToken) {
        try {
          await fetch('https://api.wazzup24.com/v3/webhooks', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
            body: JSON.stringify({
              webhooksUri: `${baseUrl}/api/instagram/webhook/${tenant.webhookToken}`,
              subscriptions: { messagesAndStatuses: true }
            }),
            signal: AbortSignal.timeout(15000)
          });
        } catch (e) { /* tarmoq xatosi — keyingi safar */ }
      }

      // 2. Xodimlar — faqat SHU kompaniyaniki
      const users = await prisma.user.findMany({
        where: { isActive: true, tenantId: row.tenantId },
        select: { id: true, fullName: true, email: true }
      }).catch(() => []);
      if (!users.length) continue;
      try {
        await fetch('https://api.wazzup24.com/v3/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
          body: JSON.stringify(users.map(u => ({ id: String(u.id), name: u.fullName || u.email, phone: '' }))),
          signal: AbortSignal.timeout(15000)
        });
      } catch (e) { /* tarmoq xatosi — keyingi safar */ }
    }
  } catch (err) {
    console.error('[Wazzup Auto-Sync] Error:', err.message);
  }
}

// Fix stuck unread counts for Instagram and Telegram chats
async function fixStuckUnreadCounts() {
  try {
    const thresholdDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const igUnreadClients = await prisma.client.findMany({
      where: { instagramUnreadCount: { gt: 0 } },
      include: { messages: { orderBy: { timestamp: 'desc' }, take: 1 } }
    }).catch(() => []);

    const igIdsToReset = [];
    for (const client of igUnreadClients) {
      const lastMsg = client.messages[0];
      if (!client.instagramId || !lastMsg || lastMsg.isOutgoing || new Date(lastMsg.timestamp) < thresholdDate) {
        igIdsToReset.push(client.id);
      }
    }

    if (igIdsToReset.length > 0) {
      await prisma.client.updateMany({
        where: { id: { in: igIdsToReset } },
        data: { instagramUnreadCount: 0 }
      }).catch(() => {});
    }

    const tgUnreadClients = await prisma.client.findMany({
      where: { telegramUnreadCount: { gt: 0 } },
      include: { telegramMessages: { orderBy: { timestamp: 'desc' }, take: 1 } }
    }).catch(() => []);

    const tgIdsToReset = [];
    for (const client of tgUnreadClients) {
      const lastMsg = client.telegramMessages[0];
      if (!client.telegramId || !lastMsg || lastMsg.isOutgoing || new Date(lastMsg.timestamp) < thresholdDate) {
        tgIdsToReset.push(client.id);
      }
    }

    if (tgIdsToReset.length > 0) {
      await prisma.client.updateMany({
        where: { id: { in: tgIdsToReset } },
        data: { telegramUnreadCount: 0 }
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[Unread Sync] Error during cleanup:', err.message);
  }
}

// OLIB TASHLANDI (audit O-04): cleanExistingLeadNotes() va cleanupDuplicateTasks()
// har boot'da BARCHA korxonalar bo'ylab jim ishlardi — (dealId, title) bir xil
// ochiq vazifalarning eskisi o'chirilardi (ikki haqiqiy "Qo'ng'iroq qilish"
// vazifasidan biri yo'qolardi), barcha Deal.notes qayta yozilardi, xato
// yutilardi. Fon ishi mijoz ma'lumotini o'chirmaydi/qayta yozmaydi; bunday
// bir martalik tozalash kerak bo'lsa — korxona bo'yicha, loglanadigan skript.

/**
 * Initialize all recurring background maintenance jobs
 */
/**
 * KUNLIK O'Z-O'ZINI TEKSHIRUV
 * ═══════════════════════════════════════════════════════════════
 * Muammoni mijozdan oldin bilish uchun. Har 6 soatda ma'lumot
 * yaxlitligi tekshiriladi va muammo topilsa xatolar jurnaliga
 * yoziladi — admin Diagnostika sahifasida ko'radi.
 *
 * Bu yerda faqat MA'LUMOT tekshiriladi (moliyaviy solishtirish uchun
 * HTTP sessiya kerak, u fon vazifasida yo'q). Ma'lumotdagi buzilish
 * esa aynan hisobni noto'g'ri chiqaradigan asosiy sabab.
 */
async function kunlikTekshiruv() {
  try {
    const prisma = require('../config/database');
    const integrity = require('../services/integrity');
    const { xatoniYoz } = require('../services/errorLog');

    const korxonalar = await prisma.tenant.findMany({ select: { id: true, name: true } }).catch(() => [{ id: 1 }]);
    for (const k of korxonalar) {
      const natija = await integrity.malumotTekshiruvi(k.id).catch(() => []);
      const muammolar = natija.filter(x => x.holat === 'xato');
      if (muammolar.length) {
        const matn = muammolar.map(x => x.sarlavha + ': ' + x.izoh).join(' | ');
        console.error(`[O'z-o'zini tekshiruv] Korxona ${k.id} — ${muammolar.length} ta muammo: ${matn}`);
        await xatoniYoz({
          tenantId: k.id, userId: null, method: 'CHECK', path: '/kunlik-tekshiruv',
          statusCode: 500,
          message: `Ma'lumot yaxlitligi: ${muammolar.length} ta muammo topildi`,
          stack: matn, requestId: null
        });
      }
    }
  } catch (e) {
    console.error("[O'z-o'zini tekshiruv] xato:", e.message);
  }
}

// TARIX: o'tgan oyni avtomatik yopish. Har soat tekshiriladi (yopilgan oy qayta
// yopilmaydi), shuning uchun server 1-kuni o'chiq bo'lsa ham keyin yopiladi.
async function autoClosePeriods(broadcast) {
  try {
    const closed = await require('../services/periodClose').runAutoClose();
    if (!closed.length) return;
    const { sendPushToRole } = require('../services/pushService');
    for (const p of closed) {
      console.log(`[Tarix] ${p.title} avtomatik yopildi (tenant ${p.tenantId}): ${p.dealsCount} sdelka, ${p.expensesCount} xarajat, ${p.tasksCount} vazifa`);
      if (typeof broadcast === 'function') {
        try { broadcast({ type: 'period_closed', tenantId: p.tenantId, periodId: p.id, title: p.title }); } catch (_) {}
      }
      sendPushToRole('admin', { title: '🗓️ Oy yopildi', body: `${p.title} Tarixga o'tdi: ${p.dealsCount} ta ishlangan sdelka, ${p.expensesCount} ta xarajat`, url: '/history' }, p.tenantId).catch(() => {});
    }
  } catch (e) {
    console.error('[Tarix] Avtomatik yopishda xato:', e.message);
  }
}

function startBackgroundJobs({ broadcast } = {}) {
  // Tarifda yo'q modulning fon vazifasini ishlatishning ma'nosi yo'q —
  // ular baribir bo'sh jadvallarni so'roqlaydi va tashqi API'larga
  // bekorga murojaat qiladi. Shuning uchun modul bo'yicha yoqiladi.
  const { hasModule } = require('../config/edition');
  const messaging = hasModule('instagram') || hasModule('telegram');

  // Initial run
  runUploadsCleanup();
  if (messaging) {
    syncWazzupUsers();
    // fixStuckUnreadCounts() — OLIB TASHLANDI (audit I-12): 24 soatdan eski
    // o'qilmagan xabarlar hisoblagichini nollar, haqiqiy o'qilmaganlar
    // belgisiz qolardi. Hisoblagich faqat chat ochilganda nollanadi.
  }

  // Ma'lumot yaxlitligini davriy tekshirish — birinchi marta 2 daqiqadan
  // keyin (ishga tushish tugasin), keyin har 6 soatda.
  setTimeout(kunlikTekshiruv, 2 * 60 * 1000);
  jobIntervals.push(setInterval(kunlikTekshiruv, 6 * 60 * 60 * 1000));

  // Xatolar jurnali cheksiz o'smasin — 30 kundan eskisi tozalanadi.
  const eskiXatolarniTozala = () => {
    try { require('../services/errorLog').eskilarniTozala(30); } catch (e) {}
  };
  jobIntervals.push(setInterval(eskiXatolarniTozala, 24 * 60 * 60 * 1000));

  // Ma'lumotni ko'chiradi — faqat production'da (lokal/test bazasiga tegmasin).
  // Tarif tekshiruvi runAutoClose ichida HAR TENANT uchun (Tenant.plan): SaaS'da
  // bitta serverda har xil tarifdagi kompaniyalar bo'ladi, build tarifi emas.
  if (process.env.NODE_ENV === 'production') {
    console.log('[Tarix] Avtomatik oy yopish yoqildi (har oyning 1-kuni, Toshkent vaqti)');
    setTimeout(() => autoClosePeriods(broadcast), 60 * 1000);
    jobIntervals.push(setInterval(() => autoClosePeriods(broadcast), 60 * 60 * 1000));
  }

  // Kunlik hisobot → Telegram: har 5 daqiqada tekshiriladi, belgilangan soatda
  // (Toshkent) bir marta yuboriladi. Faqat production'da; tarif tekshiruvi
  // runScheduled ichida har tenant uchun.
  if (process.env.NODE_ENV === 'production') {
    const tgReport = () => require('../services/dailyReportTelegram').runScheduled().catch(e => console.error('[Kunlik hisobot] Telegram:', e.message));
    setTimeout(tgReport, 90 * 1000);
    jobIntervals.push(setInterval(tgReport, 5 * 60 * 1000));
  }

  // QUVUR: muddati o'tgan nasiya SMS'i va kunlik qarz dayjesti (sozlangan soatda, kuniga bir marta) +
  // xodimlar davomati boti (Keldim/Ketdim). Faqat 'quvur' tarifidagi korxonalar uchun.
  if (process.env.NODE_ENV !== 'test') {
    const quvurTenants = async () => {
      const prisma = require('../config/database');
      return (await prisma.tenant.findMany({ where: { plan: 'quvur' }, select: { id: true } })).map(t => t.id);
    };
    const pipeTick = async () => {
      const smsSvc = require('../services/pipe/sms');
      for (const id of await quvurTenants()) await smsSvc.tick(id).catch(e => console.error('[Quvur] tick:', e.message));
    };
    setTimeout(() => { quvurTenants().then(ids => ids.forEach(id => require('../services/pipe/bot').startPolling(id))).catch(() => {}); }, 15 * 1000);
    jobIntervals.push(setInterval(pipeTick, 60 * 1000));
  }

  // Scheduled timers
  jobIntervals.push(setInterval(runUploadsCleanup, 24 * 60 * 60 * 1000));
  if (messaging) {
    jobIntervals.push(setInterval(syncWazzupUsers, 12 * 60 * 60 * 1000));
  }
}

/**
 * Stop background timers on graceful shutdown
 */
function stopBackgroundJobs() {
  jobIntervals.forEach(clearInterval);
  jobIntervals = [];
  console.log('[Background Jobs] All background intervals stopped cleanly.');
}

module.exports = {
  startBackgroundJobs,
  stopBackgroundJobs
};

