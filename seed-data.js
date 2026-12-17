/**
 * DEMO MA'LUMOT GENERATORI — faqat sinov/ko'rgazma muhiti uchun.
 *
 * ⚠️  XAVFLI: bu skript avval BARCHA biznes ma'lumotini o'chiradi
 * (sdelkalar, mijozlar, xarajatlar, vazifalar, ombor harakatlari...),
 * keyin o'rniga o'ylab topilgan namoyish ma'lumotini yozadi.
 *
 * Ilgari hech qanday himoyasi yo'q edi: `node seed-data.js` deb yozilsa,
 * ishlab turgan mijoz bazasi bir soniyada yo'q qilinib, o'rniga soxta
 * "Gulbahor Karimova", "Massajor 6-funksiyalik" kabi yozuvlar tushardi.
 * Endi uchta shart birdan bajarilishi kerak:
 *   1. NODE_ENV production bo'lmasligi;
 *   2. ALLOW_DEMO_SEED=true muhit o'zgaruvchisi;
 *   3. --yes bayrog'i buyruq satrida.
 *
 * Ishlatish (faqat bo'sh yoki sinov bazasida):
 *   ALLOW_DEMO_SEED=true node seed-data.js --yes
 */
require('dotenv').config();
const prisma = require('./src/config/database');
const { performNuclearClear } = require('./src/startup/initDb');
const { seedFullBusinessData } = require('./src/startup/seedService');

function refuse(reason) {
  console.error('\n⛔ Demo ma\'lumot yozish RAD ETILDI.');
  console.error('   Sabab: ' + reason);
  console.error('\n   Bu skript bazadagi barcha sdelka, mijoz va xarajatlarni o\'chiradi.');
  console.error('   Faqat sinov bazasida, quyidagicha ishlating:\n');
  console.error('     ALLOW_DEMO_SEED=true node seed-data.js --yes\n');
  process.exit(1);
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    refuse('NODE_ENV=production — ishlab turgan tizimda demo ma\'lumot yozib bo\'lmaydi.');
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    refuse('ALLOW_DEMO_SEED=true o\'rnatilmagan.');
  }
  if (!process.argv.includes('--yes')) {
    refuse('--yes tasdig\'i berilmagan.');
  }

  // Bazada real ma'lumot bor-yo'qligini oxirgi marta ogohlantirish uchun
  // sanab ko'ramiz — foydalanuvchi nimani yo'qotayotganini bilsin.
  const [deals, clients] = await Promise.all([
    prisma.deal.count().catch(() => 0),
    prisma.client.count().catch(() => 0)
  ]);
  console.log(`\n⚠️  O'chiriladi: ${deals} ta sdelka, ${clients} ta mijoz va ularga bog'liq barcha yozuvlar.`);
  console.log('   Demo ma\'lumot yozish boshlandi...\n');

  await performNuclearClear(prisma);
  await seedFullBusinessData(prisma);
  console.log('\n✅ Demo ma\'lumot yozildi.');
}

main()
  .then(() => prisma.$disconnect())
  .catch(err => {
    console.error('Xatolik:', err);
    prisma.$disconnect();
    process.exit(1);
  });
