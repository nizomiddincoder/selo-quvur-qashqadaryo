// Lokal ishlash: o'rnatilgan PostgreSQL (UTF8) + migratsiyalar + server. Serverda ishlatilmaydi.
const { spawnSync, spawn } = require('child_process');
const path = require('path');
const { start } = require('./pg-embedded');

(async () => {
  const db = await start();
  await db.ensureDb('selo');
  const root = path.resolve(__dirname, '..');
  const m = spawnSync(process.execPath, ['scripts/migrate-deploy.js'], { cwd: root, stdio: 'inherit' });
  if (m.status !== 0) { await db.stop(); process.exit(m.status || 1); }
  const srv = spawn(process.execPath, ['src/server.js'], { cwd: root, stdio: 'inherit' });
  const stop = async () => { srv.kill(); await db.stop().catch(() => {}); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  srv.on('exit', stop);
})().catch((e) => { console.error(e); process.exit(1); });
