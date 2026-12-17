/**
 * DEMO SIMULYATSIYA — standart holatda O'CHIQ.
 *
 * Taqdimotlar uchun tizimda "jonli" ko'rinish beruvchi generatorlar bor:
 *   • chatga xabar yuborilganda 1-2 soniyadan keyin soxta "mijoz javobi";
 *   • AI kaliti bo'lmasa qo'ng'iroqqa o'ylab topilgan transkript va baho.
 * Ishlab turgan tizimda bular HAQIQIY ma'lumotni buzadi (mijoz aytmagan
 * gap uning nomidan saqlanadi, operator KPI'si soxta baho bilan
 * hisoblanadi). Shuning uchun faqat aniq yoqilganda ishlaydi:
 *   DEMO_SIMULATION=true   (faqat demo/taqdimot serverida)
 */
function isDemoSimulation() {
  return process.env.DEMO_SIMULATION === 'true' && process.env.NODE_ENV !== 'production';
}
module.exports = { isDemoSimulation };
