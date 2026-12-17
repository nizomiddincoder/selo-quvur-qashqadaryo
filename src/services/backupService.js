const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const { BACKUPS_DIR } = require('../config/persistentDir');
const { encryptBuffer, hasBackupKey } = require('../utils/backupCrypto');

const BACKUP_FILE_RE = /^backup_selo_.+\.json(\.enc)?$/;

const BACKUP_DIR = BACKUPS_DIR;

if (!fs.existsSync(BACKUP_DIR)) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  } catch (e) {
    console.error('Backup directory create error:', e.message);
  }
}

async function createBackup() {
  try {
    // SECURITY: zaxirada BARCHA kompaniyalarning mijozlari, sdelkalari va
    // xodimlari bor. Production'da faqat shifrlangan holda yoziladi —
    // BACKUP_ENCRYPTION_KEY bo'lmasa, ochiq faylga yozilmaydi.
    const encrypt = hasBackupKey();
    if (!encrypt && process.env.NODE_ENV === 'production') {
      const msg = 'BACKUP_ENCRYPTION_KEY sozlanmagan — shifrlanmagan zaxira yozilmaydi (Railway Postgres zaxiralaridan foydalaning yoki kalit qo\'ying)';
      console.warn('⚠️ [Backup] ' + msg);
      return { success: false, error: msg };
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `backup_selo_${timestamp}.json${encrypt ? '.enc' : ''}`;
    const filepath = path.join(BACKUP_DIR, filename);

    const [users, clients, deals, tasks, stages, pipelines, warehouses, expenses] = await Promise.all([
      prisma.user.findMany({ select: { id: true, email: true, fullName: true, role: true, isActive: true, createdAt: true } }),
      prisma.client.findMany(),
      // ALL_PERIODS: yopilgan oylar (Tarix) ham zaxiraga tushadi — aks holda
      // "ochiq davr" filtri ularni tashlab ketardi va tiklashda tarix yo'qolardi
      prisma.deal.findMany({ where: { ...prisma.ALL_PERIODS } }),
      prisma.task.findMany({ where: { ...prisma.ALL_PERIODS } }),
      prisma.pipelineStage.findMany(),
      prisma.pipeline.findMany(),
      prisma.warehouseStock.findMany(),
      prisma.expense.findMany({ where: { ...prisma.ALL_PERIODS } })
    ]);

    const backupData = {
      timestamp: new Date().toISOString(),
      version: '1.0.0',
      stats: {
        users: users.length,
        clients: clients.length,
        deals: deals.length,
        tasks: tasks.length,
        warehouses: warehouses.length
      },
      data: { users, clients, deals, tasks, stages, pipelines, warehouses, expenses }
    };

    const json = Buffer.from(JSON.stringify(backupData), 'utf-8');
    fs.writeFileSync(filepath, encrypt ? encryptBuffer(json) : json, { mode: 0o600 });
    if (!encrypt) console.warn('⚠️ [Backup] Zaxira SHIFRLANMAGAN (lokal rejim). Production uchun BACKUP_ENCRYPTION_KEY qo\'ying.');
    console.log(`✅ [Backup] Bazaviy zahira yaratildi: ${filename}`);

    cleanOldBackups();
    return { success: true, filename, filepath, stats: backupData.stats };
  } catch (err) {
    console.error('⚠️ [Backup Error]:', err.message);
    return { success: false, error: err.message };
  }
}

function cleanOldBackups(maxKeep = 14) {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return;
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => BACKUP_FILE_RE.test(f))
      .map(f => ({ name: f, time: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime() }))
      .sort((a, b) => b.time - a.time);

    if (files.length > maxKeep) {
      const toDelete = files.slice(maxKeep);
      for (const item of toDelete) {
        fs.unlinkSync(path.join(BACKUP_DIR, item.name));
        console.log(`🗑️ [Backup Clean] Eski zahira o'chirildi: ${item.name}`);
      }
    }
  } catch (e) {}
}

function listBackups() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR)
      .filter(f => BACKUP_FILE_RE.test(f))
      .map(f => {
        const stat = fs.statSync(path.join(BACKUP_DIR, f));
        return {
          filename: f,
          sizeBytes: stat.size,
          createdAt: stat.mtime
        };
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch (e) {
    return [];
  }
}

// ── AVTOMATIK KUNLIK ZAXIRA ──
// Ilgari: modul yuklanganda yalang'och setInterval(24h), boshlang'ich ishga
// tushirishsiz. Railway'da har deploy/restart taymerni nollaydi va jarayon
// kamdan-kam 24 soat uzluksiz yashaydi — kunlik zaxira AMALDA HECH QACHON
// yaratilmasdi (audit O-03). Endi haqiqat manbai — BACKUPS_DIR dagi oxirgi
// fayl sanasi: boot'da (bootstrap'dan keyin, server.js) va har soatda
// "oxirgisi 24 soatdan eski yoki yo'q" tekshiriladi, eski bo'lsa darhol
// yaratiladi. Restart hech narsani buzmaydi.
const BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const BACKUP_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let schedulerTimer = null;
let backupInFlight = false;

/** Oxirgi zaxiradan beri o'tgan vaqt (ms); zaxira yo'q bo'lsa Infinity. */
function latestBackupAge(now = Date.now()) {
  const [latest] = listBackups();
  return latest ? now - new Date(latest.createdAt).getTime() : Infinity;
}

function isBackupStale(maxAgeMs = BACKUP_MAX_AGE_MS) {
  return latestBackupAge() >= maxAgeMs;
}

/** Oxirgi zaxira eski (yoki yo'q) bo'lsa yangisini yaratadi; aks holda tegmaydi. */
async function ensureFreshBackup() {
  if (backupInFlight) return { success: false, skipped: 'in-flight' };
  if (!isBackupStale()) return { success: true, skipped: 'fresh' };
  backupInFlight = true;
  try {
    return await createBackup();
  } finally {
    backupInFlight = false;
  }
}

function startBackupScheduler() {
  if (schedulerTimer) return;
  ensureFreshBackup().catch(e => console.error('[Backup] boot tekshiruvi xatosi:', e.message));
  schedulerTimer = setInterval(() => {
    ensureFreshBackup().catch(e => console.error('[Backup] soatlik tekshiruv xatosi:', e.message));
  }, BACKUP_CHECK_INTERVAL_MS);
  schedulerTimer.unref();
}

function stopBackupScheduler() {
  if (!schedulerTimer) return;
  clearInterval(schedulerTimer);
  schedulerTimer = null;
}

module.exports = {
  createBackup,
  listBackups,
  isBackupStale,
  ensureFreshBackup,
  startBackupScheduler,
  stopBackupScheduler,
  BACKUP_MAX_AGE_MS,
  BACKUP_DIR,
  BACKUP_FILE_RE
};
