# Avtomatik skanerlash natijalari

Sana: 2026-10-05 · Commit: c6ee12e · Node v20.20.2

## 1. Bog'liqliklar (npm audit, production)

| Holat | Natija |
|---|---|
| Audit oldidan (tag `pre-audit-2026-10-05`) | 4 ta: 1 critical (proxy-addr), 2 high (compression, xlsx), 1 moderate (uuid) |
| Hozir | `found 0 vulnerabilities` |

Tuzatish: commit 24a1d49 (express/proxy-addr 2.0.8, compression 1.8.2, xlsx 0.20.3 rasmiy SheetJS CDN, multer 2.x, uuid olib tashlandi).
SBOM: `docs/audit/SBOM.cyclonedx.json` (CycloneDX 1.5, production bog'liqliklari).

## 2. Statik tahlil — Semgrep 1.136.0

Qoidalar to'plami: p/javascript, p/nodejs, p/expressjs, p/owasp-top-ten, p/secrets. Skan doirasi: src, public/js, views, scripts.

| Qoida | Joy | Xulosa |
|---|---|---|
| express-path-join-resolve-traversal | src/routes/backups.js (download) | Soxta signal: `path.basename()` + `^backup_selo_…$` nom shabloni + platforma egasi |
| express-path-join-resolve-traversal | src/routes/instagram.js, telegramChat.js (upload-base64) | Soxta signal: fayl nomi `crypto.randomUUID()` + kengaytmalar ro'yxati |
| express-path-join-resolve-traversal | src/routes/kanban.js (ilova yuklash/o'chirish) | Soxta signal: UUID nom; o'chirishda `path.basename()` |
| direct-response-write | src/routes/oneC.js | Tuzatildi: javob `text/plain` |
| express-cookie-session-no-domain | src/server.js | Ataylab: host-only cookie (domain qo'yilmasa subdomenlarga yuborilmaydi — xavfsizroq) |
| express-cookie-session-no-expires | src/server.js | Soxta signal: `maxAge` (8 soat) + mutlaq muddat 12 soat |
| express-cookie-session-no-secure | src/server.js | Soxta signal: production'da `secure: true` |
| gcm-no-tag-length | src/utils/backupCrypto.js | Tuzatildi: `authTagLength: 16` |

## 3. Sirlar — gitleaks 8.30.1

| Doira | Natija |
|---|---|
| Git tarixi (barcha commitlar) | 1 ta topilma — `.env.example` dagi bo'sh `TELEPHONY_WEBHOOK_SECRET=` (soxta signal). Haqiqiy sir commit qilinmagan. |
| Ishchi papka | `.env` (git'ga kirmaydi), `backups/*.json` eski lokal zaxira (git'ga kirmaydi — **ichida haqiqiy kalitlar bor, egasi o'chirishi va kalitlarni almashtirishi kerak**), `.env.example` (soxta signal) |

## 4. Dinamik regressiya testlari

`npm test` — 9 ta to'plam. Xavfsizlik testlari: `tests/accessControl.test.js` (19), `tests/accessControl2.test.js` (16), `tests/ssrf.test.js` (2).
Uchala tarif (`EDITION` = premium / pro / basic) bilan alohida o'tkaziladi.
Audit oldidagi kodga qarshi: `accessControl-pre-audit.md` (13/14 yiqiladi) — testlar zaiflikni haqiqatan ushlashining dalili.
