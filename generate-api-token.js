/**
 * Integratsiyalar uchun API (Bearer) token yaratish.
 *
 *   node generate-api-token.js <admin-email> [muddat, masalan 30d]
 *
 * Token ichida faqat foydalanuvchi ID'si va "parol versiyasi" (pv) bor —
 * bcrypt hash YOZILMAYDI (JWT payload shifrlanmaydi, har kim o'qiy oladi).
 * Admin parolini almashtirsa, shu admin nomidan berilgan barcha tokenlar
 * avtomatik bekor bo'ladi. Muddat ko'pi bilan 90 kun.
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');
const prisma = require('./src/config/database');
const { passwordVersion } = require('./src/middleware/auth');

async function main() {
  const [email, expiresIn = '30d'] = process.argv.slice(2);
  if (!email) {
    console.error('Ishlatish: node generate-api-token.js <admin-email> [30d]');
    process.exit(1);
  }
  const days = parseInt(expiresIn, 10);
  if (!/^\d+d$/.test(expiresIn) || days < 1 || days > 90) {
    console.error('Muddat 1d..90d oralig\'ida bo\'lishi kerak (masalan 30d).');
    process.exit(1);
  }
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    console.error('❌ JWT_SECRET sozlanmagan yoki 32 belgidan qisqa.');
    process.exit(1);
  }
  const admin = await prisma.user.findFirst({ where: { email, role: 'admin', isActive: true } });
  if (!admin) {
    console.error(`❌ "${email}" — faol admin topilmadi.`);
    process.exit(1);
  }

  const token = jwt.sign(
    { id: admin.id, pv: passwordVersion(admin.password), scope: 'api' },
    secret,
    { expiresIn, algorithm: 'HS256' }
  );

  console.log('\n🔑 API token (' + expiresIn + '):\n');
  console.log(token);
  console.log('\nTokenni xavfsiz joyda saqlang. Bekor qilish uchun admin parolini almashtiring.\n');
  process.exit(0);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
