/**
 * Xavfli skriptlar uchun umumiy himoya.
 *
 * Loyihada bir nechta skript bazaga to'g'ridan-to'g'ri yozadi yoki uni
 * tozalaydi (demo ma'lumot generatorlari, reset). Ular hech qanday
 * himoyasiz edi — serverga kirish huquqi bo'lgan har kim bitta buyruq
 * bilan ishlab turgan kompaniyaning barcha sdelkalarini o'chirib, o'rniga
 * namoyish uchun o'ylab topilgan yozuvlarni qo'yishi mumkin edi.
 *
 * Endi har bir bunday skript ishga tushishidan oldin shu himoyani
 * chaqiradi. Uchta shart birdan bajarilishi kerak.
 */

function assertDestructiveAllowed(scriptName, whatItDoes) {
  const problems = [];

  if (process.env.NODE_ENV === 'production') {
    problems.push('NODE_ENV=production — ishlab turgan tizimda bunday amal bajarilmaydi');
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    problems.push('ALLOW_DEMO_SEED=true muhit o\'zgaruvchisi o\'rnatilmagan');
  }
  if (!process.argv.includes('--yes')) {
    problems.push('--yes tasdig\'i berilmagan');
  }

  if (problems.length === 0) return;

  console.error(`\n⛔ "${scriptName}" ishga tushirilmadi.`);
  console.error(`   Bu skript nima qiladi: ${whatItDoes}\n`);
  problems.forEach(p => console.error('   • ' + p));
  console.error('\n   Faqat sinov bazasida, quyidagicha ishlating:');
  console.error(`     ALLOW_DEMO_SEED=true node ${scriptName} --yes\n`);
  process.exit(1);
}

module.exports = { assertDestructiveAllowed };
