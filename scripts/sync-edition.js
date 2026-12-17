#!/usr/bin/env node
/**
 * YAGONA MANBA → TARIF NUSXASI
 *
 *   node scripts/sync-edition.js <nishon-papka> <basic|pro|premium|selo> [--dry-run]
 *
 * Bu repo (Premium) — barcha tariflar uchun yagona kod manbai. Build'lar
 * faqat src/config/edition.js dagi `EDITION` qiymati bilan farqlanadi.
 *
 * SaaS REJIMI BILAN MUNOSABAT: tarif endi TENANT darajasida (Tenant.plan,
 * src/middleware/tenant.js → edition.hasModule(name, tenant)). `EDITION`
 * esa "build tarifi" — faqat zaxira: (1) tarifi noma'lum ('legacy') yoki
 * bo'sh tenantlar initDb.ensureTenantPlans() orqali shu qiymatni oladi,
 * (2) so'rov kontekstisiz joylar (fon vazifalari, skriptlar) shunga qaraydi.
 * Shuning uchun Basic/Pro nusxasi avvalgidek ishlaydi: bitta korxonali
 * o'rnatmada yagona tenant build tarifini oladi. Bu skript Tenant.plan'ga
 * TEGMAYDI — ziddiyat yo'q.
 * Skript shu repodagi git kuzatayotgan HAR BIR faylni nishon papkaga
 * ko'chiradi, edition.js'da faqat EDITION qatorini almashtiradi va
 * nishonda bor-u, manbada yo'q (eskirgan) kuzatilayotgan fayllarni
 * o'chiradi. Nishonning o'ziga xos fayllari tegilmaydi.
 *
 * Shundan keyin nishon repoda `git diff` bilan tekshirib, commit qilinadi.
 * Shu tariqa xavfsizlik tuzatishi BIR marta yoziladi va uchala tarifga
 * bir xil yetib boradi (ilgari qo'lda ko'chirilib, biri esdan chiqardi).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SRC = path.resolve(__dirname, '..');
const [targetArg, edition] = process.argv.slice(2);
const DRY = process.argv.includes('--dry-run');

// Nishonga xos — hech qachon ustidan yozilmaydi va o'chirilmaydi
const KEEP_IN_TARGET = new Set(['README.md', '.env', '.env.local', '.claude/launch.json']);
const KEEP_PREFIXES = ['.git/', 'node_modules/', 'backups/', 'public/uploads/'];

const EDITIONS = Object.keys(require('../src/config/edition.js').__EDITION_MODULES);
if (!targetArg || !EDITIONS.includes(edition)) {
  console.error(`Ishlatish: node scripts/sync-edition.js <nishon-papka> <${EDITIONS.join('|')}> [--dry-run]`);
  process.exit(1);
}
const DST = path.resolve(targetArg);
if (DST === SRC) { console.error('Nishon manbaning o\'zi bo\'lishi mumkin emas'); process.exit(1); }
if (!fs.existsSync(path.join(DST, '.git'))) { console.error(`Nishon git repo emas: ${DST}`); process.exit(1); }

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const keep = (rel) => KEEP_IN_TARGET.has(rel) || KEEP_PREFIXES.some(p => rel.startsWith(p));

if (git(SRC, ['status', '--porcelain']).trim()) {
  console.error('Manbada commit qilinmagan o\'zgarishlar bor — avval commit qiling.');
  process.exit(1);
}

const srcFiles = git(SRC, ['ls-files', '-z']).split('\0').filter(Boolean);
const dstFiles = git(DST, ['ls-files', '-z']).split('\0').filter(Boolean);
const srcSet = new Set(srcFiles);

let copied = 0, removed = 0;
for (const rel of srcFiles) {
  if (keep(rel)) continue;
  const from = path.join(SRC, rel), to = path.join(DST, rel);
  let content = fs.readFileSync(from);
  if (rel === 'src/config/edition.js') {
    const text = content.toString('utf8');
    const replaced = text.replace(/^const EDITION = '[a-z]+';$/m, `const EDITION = '${edition}';`);
    if (replaced === text && !text.includes(`const EDITION = '${edition}';`)) {
      console.error('edition.js ichida `const EDITION = \'...\';` qatori topilmadi'); process.exit(1);
    }
    content = Buffer.from(replaced, 'utf8');
  }
  const same = fs.existsSync(to) && fs.readFileSync(to).equals(content);
  if (same) continue;
  copied++;
  if (DRY) { console.log('  ~', rel); continue; }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, content);
  fs.chmodSync(to, fs.statSync(from).mode);
}
for (const rel of dstFiles) {
  if (srcSet.has(rel) || keep(rel)) continue;
  removed++;
  if (DRY) { console.log('  -', rel); continue; }
  fs.rmSync(path.join(DST, rel), { force: true });
}

const head = git(SRC, ['rev-parse', '--short', 'HEAD']).trim();
console.log(`${DRY ? '[dry-run] ' : ''}${DST} ← Premium ${head} (EDITION='${edition}'): ${copied} fayl yangilandi, ${removed} eskirgan fayl o'chirildi.`);
