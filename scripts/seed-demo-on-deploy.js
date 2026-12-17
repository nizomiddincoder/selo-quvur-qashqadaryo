// Railway / server deploy: SEED_DEMO=true bo'lsa quvur demo ma'lumotlarini yuklaydi (faqat baza bo'sh bo'lsa).
// Demo skripti o'zi tekshiradi: quvur ma'lumoti bor bo'lsa hech narsa qo'shmaydi — shuning uchun har restartda xavfsiz.
// Xato bo'lsa ham server ishga tushishini to'smaydi (demo ixtiyoriy). Haqiqiy ishga o'tishda SEED_DEMO ni o'chiring.
const { spawnSync } = require('child_process');
const path = require('path');

if (process.env.SEED_DEMO !== 'true') process.exit(0);
if (!process.env.DATABASE_URL) {
  console.warn('[Demo] DATABASE_URL yo\'q — demo yuklanmadi.');
  process.exit(0);
}

console.log('[Demo] SEED_DEMO=true — quvur demo ma\'lumotlari tekshirilmoqda...');
const r = spawnSync(process.execPath, ['scripts/seed-quvur-demo.js'], {
  cwd: path.resolve(__dirname, '..'),
  stdio: 'inherit',
  env: process.env,
  timeout: 5 * 60 * 1000,
});
if (r.status !== 0) console.warn(`[Demo] Demo yuklashda xato (kod ${r.status}) — server baribir ishga tushadi.`);
process.exit(0);
