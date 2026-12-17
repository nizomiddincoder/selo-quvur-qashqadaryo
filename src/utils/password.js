/**
 * YAGONA parol siyosati — ilova bo'ylab bitta joyda (login sahifasidagi
 * ro'yxatdan o'tish, xodim qo'shish/tahrirlash, profil, parolni tiklash
 * skripti). Ilgari auth.js maxsus belgi talab qilardi, settings.js esa
 * yo'q, tiklash skripti faqat uzunlikni tekshirardi.
 */
function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) return "Parol kamida 8 ta belgidan iborat bo'lishi kerak";
  if (password.length > 128) return "Parol 128 belgidan oshmasligi kerak";
  if (!/[a-z]/.test(password)) return "Parolda kamida 1 ta kichik harf bo'lishi kerak";
  if (!/[A-Z]/.test(password)) return "Parolda kamida 1 ta katta harf bo'lishi kerak";
  if (!/[0-9]/.test(password)) return "Parolda kamida 1 ta raqam bo'lishi kerak";
  if (!/[^A-Za-z0-9]/.test(password)) return "Parolda kamida 1 ta maxsus belgi bo'lishi kerak (!@#$%^&*)";
  return null;
}
module.exports = { validatePassword };
