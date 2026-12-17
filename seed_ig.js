/**
 * Instagram Tozalash Skripti
 */
const { assertDestructiveAllowed } = require('./scripts/_guard');
assertDestructiveAllowed('seed_ig.js', "BARCHA Instagram xabarlarini o'chiradi");
const prisma = require('./src/config/database');

async function seed() {
  console.log('Instagram xabarlarini tozalash...');
  try {
    await prisma.instagramMessage.deleteMany({});
    console.log('✅ Instagram xabarlari tozalandi.');
  } catch(e) {
    console.warn('Xato:', e.message);
  } finally {
    await prisma.$disconnect();
    process.exit(0);
  }
}

seed().catch(console.error);
