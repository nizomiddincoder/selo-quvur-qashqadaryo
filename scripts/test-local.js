// Lokal testlar: o'rnatilgan PostgreSQL (alohida port va baza), migratsiyalar, so'ng testlar.
//   node scripts/test-local.js                 -> Selo'ning hamma testlari + quvur testlari
//   node scripts/test-local.js tests/x.test.js -> bitta fayl
process.env.EMBEDDED_PG_PORT = process.env.EMBEDDED_PG_PORT || '54330';
const { spawnSync } = require('child_process');
const path = require('path');
const embedded = require('./pg-embedded');

const root = path.resolve(__dirname, '..');
(async () => {
  const db = await embedded.start(path.join(root, 'data', 'pg-test'));
  let code = 0;
  try {
    await db.dropDb('selo_test');
    await db.ensureDb('selo_test');
    const url = db.url('selo_test');
    const env = {
      ...process.env, NODE_ENV: 'test', ALLOW_REGISTRATION: 'true', CLIENT_PLAN: '', DATABASE_URL: url, DIRECT_URL: url, DATABASE_SSL: 'false',
      DEFAULT_ADMIN_EMAIL: 'admin@selo.local', DEFAULT_ADMIN_PASSWORD: 'Admin12345!',
      JWT_SECRET: 'test-jwt-secret-0123456789abcdef0123456789', SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
    };
    const run = (args) => spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
    let r = run(['scripts/migrate-deploy.js']);
    if (r.status !== 0) throw new Error('migratsiya xato');
    const target = process.argv[2];
    r = run(target ? [target] : ['tests/run_all.js']);
    code = r.status || 0;
  } finally {
    await db.stop().catch(() => {});
  }
  process.exit(code);
})().catch((e) => { console.error(e); process.exit(1); });


