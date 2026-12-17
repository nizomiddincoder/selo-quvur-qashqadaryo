/**
 * TO'LIQ ZAXIRA (CLI) — barcha korxonalar, barcha jadvallar.
 *
 *   node scripts/backup_database.js               # BACKUP_ENCRYPTION_KEY bilan → .json.enc
 *   node scripts/backup_database.js --plaintext   # kalitsiz, faqat lokal (production'da rad etiladi)
 *
 * Jadvallar ro'yxati va tartibi — src/config/backupTables.js (tiklash skripti
 * va tests/backupRestore.test.js ham shuni ishlatadi). Birorta jadvalni o'qib
 * bo'lmasa zaxira YOZILMAYDI va 1 kodi bilan chiqadi: "jim" qisqargan zaxira
 * tiklanganda o'sha jadvalni butunlay bo'shatib qo'yardi.
 *
 * Fayllar BACKUPS_DIR ga yoziladi (src/config/persistentDir.js): PERSISTENT_DATA_DIR
 * sozlangan bo'lsa <volume>/backups, aks holda ./backups. Ilgari har doim
 * ./backups edi — Railway'da efemer disk, deploy'da yo'qolardi (audit O-03).
 *
 *   full_backup_<vaqt>.json(.enc)   va   full_backup_LATEST.json(.enc)
 *
 * Tiklash: ALLOW_RESTORE=true node scripts/restore_database.js <fayl> --yes
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const prisma = require('../src/config/database');
const { BACKUPS_DIR } = require('../src/config/persistentDir');
const { BACKUP_TABLES, PERIOD_TABLES } = require('../src/config/backupTables');
const { encryptBuffer, hasBackupKey } = require('../src/utils/backupCrypto');

const FORMAT = 'selo-full-backup';
const FORMAT_VERSION = 2;

async function runBackup() {
  console.log('🔄 Bazadan to\'liq nusxa (Full Backup) olinmoqda...');

  // Shifrlash: BACKUP_ENCRYPTION_KEY bo'lsa .json.enc yoziladi. Kalitsiz
  // ochiq JSON faqat --plaintext bilan va production'dan tashqarida —
  // bu faylda parol hash'lari va integratsiya kalitlari bor.
  const encrypt = hasBackupKey();
  if (!encrypt && (process.env.NODE_ENV === 'production' || !process.argv.includes('--plaintext'))) {
    console.error('❌ BACKUP_ENCRYPTION_KEY sozlanmagan. Shifrlanmagan zaxira uchun (faqat lokal): --plaintext');
    process.exit(1);
  }

  const payload = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    backupTimestamp: new Date().toISOString(),
    tables: [...BACKUP_TABLES],
    recordsCount: {},
    data: {}
  };

  const failures = [];
  for (const table of BACKUP_TABLES) {
    const delegate = prisma[table];
    if (!delegate || typeof delegate.findMany !== 'function') {
      failures.push(`${table}: Prisma Client'da bunday model yo'q (npx prisma generate kerakmi?)`);
      continue;
    }
    try {
      // deal/task/expense: yopilgan oylar (Tarix) ham tushishi uchun ALL_PERIODS
      const rows = await delegate.findMany(PERIOD_TABLES.has(table) ? { where: { ...prisma.ALL_PERIODS } } : undefined);
      payload.data[table] = rows;
      payload.recordsCount[table] = rows.length;
      console.log(`  ✓ ${table}: ${rows.length} ta yozuv`);
    } catch (err) {
      failures.push(`${table}: ${err.message}`);
    }
  }

  if (failures.length) {
    console.error('\n❌ Zaxira YOZILMADI — quyidagi jadvallar o\'qilmadi (qisqargan zaxira tiklanganda ularni bo\'shatib qo\'yardi):');
    failures.forEach(f => console.error('   • ' + f));
    process.exit(1);
  }

  if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });

  const stamp = payload.backupTimestamp.replace(/[:.]/g, '-');
  const ext = encrypt ? '.json.enc' : '.json';
  const filepath = path.join(BACKUPS_DIR, `full_backup_${stamp}${ext}`);
  const latestPath = path.join(BACKUPS_DIR, `full_backup_LATEST${ext}`);

  const json = Buffer.from(JSON.stringify(payload), 'utf-8');
  const out = encrypt ? encryptBuffer(json) : json;
  fs.writeFileSync(filepath, out, { mode: 0o600 });
  fs.writeFileSync(latestPath, out, { mode: 0o600 });

  const total = Object.values(payload.recordsCount).reduce((a, b) => a + b, 0);
  console.log('\n======================================================');
  console.log(`✅ BAZA TO'LIQ SAQLANDI (${BACKUP_TABLES.length} jadval, ${total} yozuv${encrypt ? ', shifrlangan' : ', SHIFRLANMAGAN'}):`);
  console.log(`   1) ${filepath}`);
  console.log(`   2) ${latestPath}`);
  console.log('======================================================\n');
}

runBackup()
  .catch((err) => {
    console.error('❌ Backup xatosi:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
  });
