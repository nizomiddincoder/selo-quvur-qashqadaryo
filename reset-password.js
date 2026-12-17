/**
 * Bitta foydalanuvchining parolini almashtirish.
 * Ishlatish: node reset-password.js <email> <yangi_parol>
 */
const { PrismaClient } = require('@prisma/client')
const bcrypt = require('bcryptjs')
require('dotenv').config()

const prisma = new PrismaClient()

async function main() {
  const [email, givenPassword] = process.argv.slice(2)

  if (!email) {
    console.error('Ishlatish: node reset-password.js <email> [yangi_parol]')
    console.error('Parol berilmasa — kuchli vaqtinchalik parol yaratiladi (shell tarixida qolmaydi).')
    process.exit(1)
  }
  // Vaqtinchalik parol: foydalanuvchi birinchi kirishda o'zinikini qo'yishga majbur
  const newPassword = givenPassword || ('Tmp-' + require('crypto').randomBytes(9).toString('base64url') + '9a!')
  const pwErr = require('./src/utils/password').validatePassword(newPassword)
  if (pwErr) {
    console.error('Xato: ' + pwErr)
    process.exit(1)
  }

  const hash = await bcrypt.hash(newPassword, 12)

  const result = await prisma.user.updateMany({
    where: { email },
    data: { password: hash, mustChangePassword: true }
  })

  if (result.count === 0) {
    console.error(`Xato: "${email}" emailli foydalanuvchi topilmadi`)
    process.exit(1)
  }

  console.log(`✅ ${email} uchun parol yangilandi. Keyingi kirishda parolni o'zgartirish so'raladi.`)
  if (!givenPassword) console.log(`   Vaqtinchalik parol: ${newPassword}`)
}

main()
  .catch(e => console.error('Xato:', e.message))
  .finally(() => prisma.$disconnect())
