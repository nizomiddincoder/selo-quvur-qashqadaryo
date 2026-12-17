// Lokal ishlash va testlar uchun o'rnatilgan PostgreSQL (npm: embedded-postgres).
// Serverda (Railway / mijoz serveri) ishlatilmaydi — u yerda DATABASE_URL beriladi.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const PORT = Number(process.env.EMBEDDED_PG_PORT || 54329);
const USER = 'selo';
const PASS = 'selo-local';

async function start(dir = path.join(root, 'data', 'pg')) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
  // UTF8 shart: kirill/lotin qidiruv (xaridor ismlari) Windows'ning WIN1251 kodirovkasida ishlamaydi
  const pg = new EmbeddedPostgres({
    databaseDir: dir, user: USER, password: PASS, port: PORT, persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
  });
  if (fresh) await pg.initialise();
  await pg.start();
  return {
    pg,
    url: (db) => `postgresql://${USER}:${PASS}@localhost:${PORT}/${db}`,
    async ensureDb(name) {
      try { await pg.createDatabase(name); } catch (e) { if (!/already exists/i.test(String(e.message))) throw e; }
    },
    async dropDb(name) {
      try { await pg.dropDatabase(name); } catch (e) { /* mavjud emas */ }
    },
    stop: () => pg.stop(),
  };
}

module.exports = { start, PORT };

// `node scripts/pg-embedded.js` — lokal bazani ishga tushirib, ochiq qoldiradi (npm run db)
if (require.main === module) {
  (async () => {
    const db = await start();
    await db.ensureDb('selo');
    console.log(`Lokal PostgreSQL tayyor: ${db.url('selo')}`);
    console.log("To'xtatish: Ctrl+C");
    const stop = async () => { await db.stop().catch(() => {}); process.exit(0); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  })().catch((e) => { console.error(e); process.exit(1); });
}
