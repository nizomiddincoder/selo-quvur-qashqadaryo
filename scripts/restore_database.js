/**
 * XAVFLI: bazadagi zaxira qamrovidagi BARCHA jadvallarni tozalab, zaxiradan
 * qayta yozadi (barcha korxonalar).
 *
 *   ALLOW_RESTORE=true node scripts/restore_database.js <fayl> --yes
 *   (fayl berilmasa: BACKUPS_DIR/full_backup_LATEST.json(.enc))
 *
 * Jadvallar ro'yxati va tartibi — src/config/backupTables.js: tozalash teskari
 * tartibda (bola → ota), yozish to'g'ri tartibda (ota → bola). Hammasi BITTA
 * tranzaksiyada: birorta jadval yozilmasa baza o'zgarishsiz qoladi (ilgari
 * xato yutilib, yarim tiklangan baza qolardi — audit O-03).
 *
 * Sana ustunlari Prisma datamodel'idan aniqlanadi (faqat haqiqiy DateTime
 * maydonlar Date'ga aylantiriladi — ISO ko'rinishdagi String maydonlarga
 * tegilmaydi).
 */
if (process.env.ALLOW_RESTORE !== 'true' || !process.argv.includes('--yes')) {
  console.error('⛔ Tiklash bazadagi BARCHA ma\'lumotni o\'chiradi.');
  console.error('   Davom etish uchun: ALLOW_RESTORE=true node scripts/restore_database.js <fayl> --yes');
  process.exit(1);
}
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const prisma = require('../src/config/database');
const { Prisma } = require('@prisma/client');
const { BACKUPS_DIR } = require('../src/config/persistentDir');
const { BACKUP_TABLES, delegateName } = require('../src/config/backupTables');
const { decryptBuffer, isEncrypted } = require('../src/utils/backupCrypto');

const BATCH = 500;

/** delegat nomi → DateTime maydonlar to'plami (Prisma datamodel'dan). */
function dateTimeFieldsByTable() {
  const map = {};
  for (const m of Prisma.dmmf.datamodel.models) {
    map[delegateName(m.name)] = new Set(m.fields.filter(f => f.type === 'DateTime').map(f => f.name));
  }
  return map;
}

function resolveFile(arg) {
  if (arg && !arg.startsWith('--')) return arg;
  for (const name of ['full_backup_LATEST.json.enc', 'full_backup_LATEST.json',
    'backup_before_demo_LATEST.json.enc', 'backup_before_demo_LATEST.json']) {
    const p = path.join(BACKUPS_DIR, name);
    if (fs.existsSync(p)) return p;
  }
  return path.join(BACKUPS_DIR, 'full_backup_LATEST.json');
}

async function runRestore(targetFile) {
  const chosenFile = resolveFile(targetFile);
  if (!fs.existsSync(chosenFile)) {
    console.error(`❌ Backup fayli topilmadi: ${chosenFile}`);
    process.exit(1);
  }

  console.log(`🔄 Qayta tiklash boshlandi: ${chosenFile}`);
  const buf = fs.readFileSync(chosenFile);
  const backup = JSON.parse((isEncrypted(buf) ? decryptBuffer(buf) : buf).toString('utf-8'));
  const data = backup.data || {};

  // Ilova ichidagi kunlik zaxira (backupService) QISMAN: sozlamalar,
  // to'lovlar, xabarlar, parollar yo'q va jadval nomlari boshqa (users,
  // clients...). Undan "to'liq tiklash" bazani tozalab, deyarli hech narsa
  // qaytarmas edi — shuning uchun rad etiladi.
  if (!data.tenant && !data.user && (data.users || data.clients)) {
    console.error('❌ Bu qisman (ilova ichidagi kunlik) zaxira — to\'liq tiklash uchun scripts/backup_database.js zaxirasi kerak.');
    process.exit(1);
  }

  const missing = BACKUP_TABLES.filter(t => !Array.isArray(data[t]));
  if (missing.length) {
    console.warn(`⚠️  Zaxirada quyidagi jadvallar yo'q (eski format) — ular tozalanadi va BO'SH qoladi: ${missing.join(', ')}`);
  }
  const unknown = Object.keys(data).filter(t => !BACKUP_TABLES.includes(t));
  if (unknown.length) {
    console.warn(`⚠️  Zaxiradagi noma'lum jadvallar o'tkazib yuboriladi: ${unknown.join(', ')}`);
  }

  const dtFields = dateTimeFieldsByTable();
  const restored = {};

  await prisma.$transaction(async (tx) => {
    console.log('🧹 Baza tozalanyapti (bola → ota)...');
    for (const t of [...BACKUP_TABLES].reverse()) {
      await tx[t].deleteMany();
    }

    console.log('📥 Ma\'lumotlar tiklanmoqda (ota → bola)...');
    for (const t of BACKUP_TABLES) {
      const items = data[t];
      if (!Array.isArray(items) || items.length === 0) { restored[t] = 0; continue; }
      const dates = dtFields[t] || new Set();
      for (let i = 0; i < items.length; i += BATCH) {
        const chunk = items.slice(i, i + BATCH).map(item => {
          const row = { ...item };
          for (const key of dates) {
            if (typeof row[key] === 'string') row[key] = new Date(row[key]);
          }
          return row;
        });
        await tx[t].createMany({ data: chunk });
      }
      restored[t] = items.length;
      console.log(`  ✓ ${t}: ${items.length} ta yozuv tiklandi`);
    }
  }, { timeout: 15 * 60 * 1000, maxWait: 30 * 1000 });

  // ID hisoblagichlarini (sequence) MAX(id) ga tenglash — ro'yxat qo'lda
  // emas, bazaning o'z katalogidan olinadi (yangi jadvallar ham qamraladi).
  try {
    const seqs = await prisma.$queryRawUnsafe(`
      SELECT c.table_name AS t, c.column_name AS col
      FROM information_schema.columns c
      WHERE c.table_schema = current_schema() AND c.column_default LIKE 'nextval(%'`);
    for (const { t: tbl, col } of seqs) {
      // Nomlar bazaning o'z katalogidan — foydalanuvchi kiritmasi emas
      const T = tbl.replace(/"/g, ''); const C = col.replace(/"/g, '');
      await prisma.$executeRawUnsafe(
        `SELECT setval(pg_get_serial_sequence('"${T}"', '${C.replace(/'/g, '')}'), COALESCE(MAX("${C}"), 0) + 1, false) FROM "${T}"`
      ).catch(() => {});
    }
    console.log(`  ✓ ${seqs.length} ta ID hisoblagich sinxronlandi`);
  } catch (e) {
    console.warn('  ⚠️ Sequence sinxronlashda xatolik:', e.message);
  }

  const total = Object.values(restored).reduce((a, b) => a + b, 0);
  console.log('\n======================================================');
  console.log(`🎉 BAZA ZAXIRADAN TIKLANDI: ${BACKUP_TABLES.length} jadval, ${total} yozuv`);
  console.log('======================================================\n');
}

runRestore(process.argv[2])
  .catch((err) => {
    console.error('❌ Restore xatosi (tranzaksiya qaytarildi, baza o\'zgarmadi):', err.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
  });
