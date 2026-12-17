/**
 * XATOLAR JURNALI
 * ═══════════════════════════════════════════════════════════════
 * Muammo: server xatosi faqat konsolga yozilardi. Railway'da konteyner
 * qayta ishga tushsa loglar yo'qoladi va "kecha nima bo'ldi?" degan
 * savolga javob qolmaydi. Mijoz "tizim ishlamadi" desa, tekshirishga
 * hech narsa yo'q edi.
 *
 * Yechim: har bir server xatosi bazaga yoziladi — vaqti, foydalanuvchi,
 * qaysi so'rov, xato matni va stack. Admin uni Diagnostika sahifasida
 * ko'radi.
 *
 * Jadval raw SQL bilan yaratiladi (Prisma sxemasiga tegmasdan), shunda
 * mavjud o'rnatmalarda migratsiya talab qilinmaydi.
 */

const prisma = require('../config/database');

let jadvalTayyor = false;

async function jadvalniTayyorla() {
  if (jadvalTayyor) return true;
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS error_logs (
        id          SERIAL PRIMARY KEY,
        "tenantId"  INTEGER,
        "userId"    INTEGER,
        method      VARCHAR(10),
        path        VARCHAR(500),
        "statusCode" INTEGER,
        message     TEXT,
        stack       TEXT,
        "requestId" VARCHAR(64),
        "createdAt" TIMESTAMP DEFAULT NOW()
      );
    `);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS error_logs_created_idx ON error_logs ("createdAt" DESC);`);
    jadvalTayyor = true;
    return true;
  } catch (e) {
    console.warn('[Xatolar jurnali] jadval yaratilmadi:', e.message);
    return false;
  }
}

/**
 * Xatoni yozib qo'yadi. Hech qachon o'zi xato tashlamaydi — jurnal
 * ishlamay qolgani uchun asosiy so'rov buzilmasligi kerak.
 */
async function xatoniYoz({ tenantId, userId, method, path, statusCode, message, stack, requestId }) {
  try {
    if (!(await jadvalniTayyorla())) return;
    await prisma.$executeRawUnsafe(
      `INSERT INTO error_logs ("tenantId","userId",method,path,"statusCode",message,stack,"requestId")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      tenantId || null, userId || null,
      String(method || '').slice(0, 10), String(path || '').slice(0, 500),
      statusCode || 500, String(message || '').slice(0, 4000),
      String(stack || '').slice(0, 8000), String(requestId || '').slice(0, 64)
    );
  } catch (e) { /* jurnal ishlamasa — jim o'tamiz */ }
}

/** Oxirgi xatolar (admin ko'rish uchun). */
async function oxirgiXatolar(tenantId, limit = 50) {
  try {
    if (!(await jadvalniTayyorla())) return [];
    return await prisma.$queryRawUnsafe(
      `SELECT id, method, path, "statusCode", message, "requestId", "createdAt"
       FROM error_logs WHERE "tenantId" = $1 OR "tenantId" IS NULL
       ORDER BY "createdAt" DESC LIMIT $2`, tenantId, Math.min(Number(limit) || 50, 200));
  } catch (e) { return []; }
}

/** Oxirgi 24 soat va 7 kun kesimida xatolar soni. */
async function xatoStatistikasi(tenantId) {
  try {
    if (!(await jadvalniTayyorla())) return { kun: 0, hafta: 0, engKopUchraydigan: [] };
    const [kun] = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM error_logs
       WHERE ("tenantId" = $1 OR "tenantId" IS NULL) AND "createdAt" > now() - interval '24 hours'`, tenantId);
    const [hafta] = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM error_logs
       WHERE ("tenantId" = $1 OR "tenantId" IS NULL) AND "createdAt" > now() - interval '7 days'`, tenantId);
    const engKop = await prisma.$queryRawUnsafe(
      `SELECT path, count(*)::int AS soni FROM error_logs
       WHERE ("tenantId" = $1 OR "tenantId" IS NULL) AND "createdAt" > now() - interval '7 days'
       GROUP BY path ORDER BY soni DESC LIMIT 5`, tenantId);
    return { kun: kun.n, hafta: hafta.n, engKopUchraydigan: engKop };
  } catch (e) { return { kun: 0, hafta: 0, engKopUchraydigan: [] }; }
}

/** Eski yozuvlarni tozalash — jadval cheksiz o'smasin. */
async function eskilarniTozala(kun = 30) {
  try {
    if (!(await jadvalniTayyorla())) return 0;
    return await prisma.$executeRawUnsafe(
      `DELETE FROM error_logs WHERE "createdAt" < now() - interval '${Number(kun) || 30} days'`);
  } catch (e) { return 0; }
}

module.exports = { xatoniYoz, oxirgiXatolar, xatoStatistikasi, eskilarniTozala, jadvalniTayyorla };
