#!/usr/bin/env node
/**
 * Sxemani bazaga QAT'IY, versiyalangan migratsiyalar bilan moslashtirish.
 *
 *   node scripts/migrate-deploy.js
 *   (Procfile, `npm start` → prestart, `npm run db:migrate`)
 *
 * Ilgari har install/build/boot'da `prisma db push --accept-data-loss`
 * bajarilardi: maydon qayta nomlansa ustun (va undagi ma'lumot) so'zsiz
 * o'chirilardi, migratsiya tarixi esa .gitignore'da edi (audit O-01).
 *
 * Endi:
 *   1. Sxema o'zgarishi FAQAT `prisma/migrations/` dagi commit qilingan SQL
 *      fayllar orqali (lokal: `npm run db:migrate:dev -- --name <nom>`).
 *   2. Bu skript `prisma migrate deploy` ni chaqiradi — u hali qo'llanmagan
 *      migratsiyalarni tartib bilan bajaradi, hech qachon o'z-o'zidan DROP
 *      qilmaydi va `--accept-data-loss` degan narsa unda yo'q.
 *   3. BASELINE: migratsiya tarixi yo'q, lekin jadvallari bor eski baza
 *      (production hozir shunday) uchun `0_init` avtomatik "qo'llangan" deb
 *      belgilanadi (`prisma migrate resolve --applied 0_init`). Aks holda
 *      deploy birinchi marta "relation already exists" bilan to'xtab qolardi.
 *      Bo'sh bazada bu qadam o'tkazib yuboriladi va deploy hammasini yaratadi.
 *   4. Migratsiya XATO bersa jarayon nolmas kod bilan tugaydi va server ishga
 *      tushmaydi — noto'g'ri sxema bilan ishlab ma'lumotni buzgandan ko'ra
 *      deploy to'xtagani yaxshi (ilgari xato yutilib, server baribir ketardi).
 */
const path = require('path');
const { execSync } = require('child_process');

try { require('dotenv').config(); } catch (_) { /* dotenv yo'q — env tayyor deb hisoblanadi */ }

const ROOT = path.join(__dirname, '..');
const BASELINE = '0_init';
const dbUrl = process.env.DATABASE_URL || '';

if (!dbUrl) {
  console.error('[Migrate] DATABASE_URL sozlanmagan — migratsiya bajarilmadi.');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(dbUrl)) {
  console.log('[Migrate] DATABASE_URL PostgreSQL emas — prisma migrate o\'tkazib yuborildi.');
  process.exit(0);
}
// schema.prisma `directUrl = env("DIRECT_URL")` talab qiladi; Railway'ning o'z
// Postgres'i faqat DATABASE_URL beradi (pooler yo'q) — ikkalasi bir xil bo'lsa kifoya.
if (!process.env.DIRECT_URL) process.env.DIRECT_URL = dbUrl;

/** URL'dagi `?schema=` (Prisma) — bo'lmasa `public`. */
function schemaName(url) {
  try { return (new URL(url).searchParams.get('schema') || 'public').replace(/"/g, ''); } catch (_) { return 'public'; }
}

/** Bitta `pg` ulanish ichida `fn` ni bajaradi. SSL qoidasi src/server.js dagi sessiya pool bilan bir xil. */
async function withPg(fn) {
  const { Client } = require('pg');
  const attempt = async (ssl) => {
    const client = new Client({ connectionString: dbUrl, ssl });
    await client.connect();
    try { return await fn(client); } finally { await client.end().catch(() => {}); }
  };
  const primary = process.env.DATABASE_SSL === 'false'
    ? false
    : { rejectUnauthorized: process.env.DATABASE_SSL_STRICT === 'true' };
  try {
    return await attempt(primary);
  } catch (e) {
    // Lokal Postgres SSL'siz bo'lsa (DATABASE_SSL ko'rsatilmagan) — SSL'siz qayta urinamiz
    if (primary !== false && /does not support SSL/i.test(e.message || '')) return attempt(false);
    throw e;
  }
}

/**
 * Baseline kerakmi? Faqat "jadvallar bor, lekin _prisma_migrations tarixi yo'q
 * (yoki bo'sh)" holatida — ya'ni `db push` bilan yaratilgan eski baza.
 */
async function needsBaseline() {
  const schema = schemaName(dbUrl);
  return withPg(async (client) => {
    const { rows: [r] } = await client.query(
      'SELECT to_regclass($1) IS NOT NULL AS has_history, to_regclass($2) IS NOT NULL AS has_tables',
      [`"${schema}"."_prisma_migrations"`, `"${schema}"."Deal"`]
    );
    if (!r.has_tables) return false;   // bo'sh baza — deploy hammasini o'zi yaratadi
    if (!r.has_history) return true;   // jadvallar bor, tarix yo'q — baseline kerak
    const { rows: [h] } = await client.query(`SELECT count(*)::int AS n FROM "${schema}"."_prisma_migrations"`);
    return h.n === 0;                  // tarix jadvali bor-u bo'sh — ham baseline
  });
}

function prisma(args) {
  console.log(`[Migrate] npx prisma ${args}`);
  execSync(`npx prisma ${args}`, { stdio: 'inherit', cwd: ROOT, env: process.env });
}

(async () => {
  try {
    if (await needsBaseline()) {
      console.log(`[Migrate] Mavjud bazada migratsiya tarixi yo'q — "${BASELINE}" baseline deb belgilanadi (ma'lumotga tegilmaydi).`);
      prisma(`migrate resolve --applied ${BASELINE}`);
    }
    prisma('migrate deploy');
    console.log('[Migrate] Sxema migratsiyalari muvaffaqiyatli qo\'llandi.');
  } catch (err) {
    console.error('[Migrate] XATO — server ishga tushirilmaydi:', err.message);
    process.exit(1);
  }
})();
