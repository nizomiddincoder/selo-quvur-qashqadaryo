/**
 * SAAS: RO'YXATDAN O'TISH → TENANT IZOLYATSIYASI → TARIF → SINOV TUGASHI
 *
 * Haqiqiy serverni alohida portda ishga tushiradi va brauzer kabi
 * (sessiya cookie + CSRF) ishlaydi:
 *   1. /register sahifasi ochiq; honeypot va zaif parol rad etiladi.
 *   2. Haqiqiy ro'yxat → tenant (plan 'pro', 14 kun, isDemo), admin,
 *      voronka + bosqichlar (kind bilan), namuna ma'lumotlar — hammasi
 *      yangi tenantId bilan; avtomatik kirilgan.
 *   3. Ikkinchi korxona birinchisining sdelka/mijozlarini ko'rmaydi.
 *   4. Tarif TENANTDAN o'qiladi: 'pro' korxona uchun Trello (premium) 404,
 *      premium korxona (JWT) uchun ochiq.
 *   5. Sinov tugagach: POST/PATCH 402, GET va sahifalar ochiq, chiqish va
 *      qayta kirish ishlaydi.
 * Tenant keshi o'chirilgan (TENANT_CACHE_TTL_MS=0) — bazadagi o'zgarish
 * darhol ko'rinadi. Oxirida yaratilgan tenantlar to'liq o'chiriladi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const edition = require('../src/config/edition');

const PORT = 3104;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development', TENANT_CACHE_TTL_MS: '0' },
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let tries = 0;
    const tick = async () => {
      try { await fetch(`${BASE}/login`); return resolve(proc); } catch (_) { /* hali tayyor emas */ }
      if (++tries > 80) { proc.kill(); return reject(new Error('Server ishga tushmadi')); }
      setTimeout(tick, 250);
    };
    tick();
  });
}

/** Brauzer sessiyasi: cookie jar + CSRF sarlavhasi. */
function browser() {
  const jar = new Map();
  function absorb(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function call(method, url, body, extraHeaders = {}) {
    const headers = { Cookie: cookieHeader(), ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (jar.has('XSRF-TOKEN')) headers['X-CSRF-Token'] = decodeURIComponent(jar.get('XSRF-TOKEN'));
    const res = await fetch(BASE + url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    absorb(res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { /* HTML */ }
    return { status: res.status, json, text, headers: res.headers };
  }
  return { call, jar };
}

async function api(token, method, url, body) {
  const res = await fetch(BASE + url, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null; try { json = await res.json(); } catch (_) { /* bo'sh */ }
  return { status: res.status, json };
}

async function deleteTenant(tenantId) {
  if (!tenantId) return;
  const t = (m, where) => prisma[m].deleteMany({ where }).catch(() => {});
  // tenantId ustuni yo'q bola jadvallar — ota orqali
  for (const m of ['taskActivity', 'taskComment', 'taskAttachment', 'taskChecklistItem']) await t(m, { task: { tenantId } });
  await t('taskLabel', { board: { tenantId } });
  await t('taskColumn', { board: { tenantId } });
  // Bola → ota tartibida (sahifalar o'zi yaratgan yozuvlar — Trello doskasi va h.k. — ham)
  for (const m of ['activityLog', 'dealStageHistory', 'callLog', 'task', 'taskBoard', 'installment', 'dealPayment', 'expense',
    'deal', 'contact', 'company', 'client', 'warehouseLog', 'warehouseStock', 'warehouse', 'productCatalog',
    'pipelineStage', 'pipeline', 'companySettings', 'userSessionLog', 'pushSubscription', 'user']) await t(m, { tenantId });
  await prisma.tenant.delete({ where: { id: tenantId } }).catch((e) => console.warn(`  [cleanup] tenant ${tenantId}: ${e.message.split('\n').pop()}`));
}

async function runSaasRegistrationTests() {
  console.log('\n==================================================');
  console.log("🏢 RUNNING SAAS REGISTRATION / TENANT ISOLATION / TRIAL TESTS");
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now();
  const emailA = `saas-a-${stamp}@test.local`;
  const emailB = `saas-b-${stamp}@test.local`;
  const PASSWORD = 'Sinov#2026x';
  let tenantA = null, tenantB = null, premiumTenantId = null, premiumAdmin = null;
  let server;

  try {
    server = await startServer();
    const A = browser();
    const B = browser();

    await test('GET /register ochiq sahifa (forma va honeypot bor)', async () => {
      const r = await A.call('GET', '/register');
      assert.strictEqual(r.status, 200);
      assert.ok(r.text.includes('id="regForm"'), 'forma yo\'q');
      assert.ok(r.text.includes('name="website"'), 'honeypot maydoni yo\'q');
      assert.ok(A.jar.has('XSRF-TOKEN'), 'CSRF cookie berilmadi');
    });

    await test('Honeypot to\'ldirilgan so\'rov rad etiladi (400), tenant yaratilmaydi', async () => {
      const before = await prisma.tenant.count();
      const r = await A.call('POST', '/api/auth/register', { companyName: 'Bot', fullName: 'Bot', email: `bot-${stamp}@test.local`, password: PASSWORD, website: 'http://spam' });
      assert.strictEqual(r.status, 400);
      assert.strictEqual(await prisma.tenant.count(), before);
    });

    await test('Zaif parol va noto\'g\'ri email rad etiladi (400)', async () => {
      const r1 = await A.call('POST', '/api/auth/register', { companyName: 'X', fullName: 'X Y', email: emailA, password: '12345678' });
      assert.strictEqual(r1.status, 400);
      const r2 = await A.call('POST', '/api/auth/register', { companyName: 'X', fullName: 'X Y', email: 'notanemail', password: PASSWORD });
      assert.strictEqual(r2.status, 400);
    });

    await test('CSRF tokensiz ro\'yxat rad etiladi (403)', async () => {
      const res = await fetch(BASE + '/api/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: [...A.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
        body: JSON.stringify({ companyName: 'X', fullName: 'X Y', email: emailA, password: PASSWORD })
      });
      assert.strictEqual(res.status, 403);
    });

    await test('Ro\'yxat: tenant (pro, 14 kun, demo) + admin + voronka + namuna, avtomatik kirish', async () => {
      const r = await A.call('POST', '/api/auth/register', {
        companyName: "Sinov Korxona A <b>o'zi</b>", fullName: 'Ali Valiyev', email: emailA, phone: '90 123 45 67', password: PASSWORD, withDemo: true
      });
      assert.strictEqual(r.status, 201, JSON.stringify(r.json));
      assert.strictEqual(r.json.user.role, 'admin');
      tenantA = r.json.tenant.id;
      assert.ok(tenantA && tenantA !== 1);

      const t = await prisma.tenant.findUnique({ where: { id: tenantA } });
      assert.strictEqual(t.plan, 'pro');
      assert.strictEqual(t.isDemo, true);
      const days = (new Date(t.trialEndsAt) - Date.now()) / 86400000;
      assert.ok(days > 13.9 && days <= 14.01, `trialEndsAt ${days} kun`);

      const admin = await prisma.user.findUnique({ where: { email: emailA } });
      assert.strictEqual(admin.tenantId, tenantA);
      assert.strictEqual(admin.mustChangePassword, false);
      assert.strictEqual(admin.phone, '+998901234567');
      assert.strictEqual(admin.isPlatformOwner, false);

      const cs = await prisma.companySettings.findUnique({ where: { tenantId: tenantA } });
      // Teglar olib tashlanadi, apostrof (o'zbekcha nomlar) qoladi
      assert.strictEqual(cs.companyName, "Sinov Korxona A bo'zi/b");
      assert.ok(JSON.parse(cs.expenseCategories).length >= 5, 'xarajat kategoriyalari yo\'q');

      const pipelines = await prisma.pipeline.findMany({ where: { tenantId: tenantA }, include: { stages: true } });
      assert.strictEqual(pipelines.length, 1);
      assert.strictEqual(pipelines[0].isDefault, true);
      const kinds = pipelines[0].stages.map(s => s.kind).sort();
      assert.deepStrictEqual(kinds, ['callback', 'debtor', 'lost', 'nasiya', 'negotiation', 'new', 'no_answer', 'won']);
      assert.ok(pipelines[0].stages.every(s => s.tenantId === tenantA));

      // Namuna ma'lumotlar — faqat shu tenantda
      const [clients, deals, tasks, expenses] = await Promise.all([
        prisma.client.count({ where: { tenantId: tenantA } }),
        prisma.deal.count({ where: { tenantId: tenantA } }),
        prisma.task.count({ where: { tenantId: tenantA } }),
        prisma.expense.count({ where: { tenantId: tenantA } })
      ]);
      assert.ok(clients >= 5 && clients <= 8, `mijozlar ${clients}`);
      assert.ok(deals >= 10 && deals <= 15, `sdelkalar ${deals}`);
      assert.strictEqual(tasks, 5);
      assert.strictEqual(expenses, 3);
      const stageIds = new Set(pipelines[0].stages.map(s => s.id));
      const dealRows = await prisma.deal.findMany({ where: { tenantId: tenantA }, select: { stageId: true, status: true } });
      assert.ok(dealRows.every(d => stageIds.has(d.stageId)), 'sdelka begona bosqichda');
      assert.ok(dealRows.some(d => d.status === 'won') && dealRows.some(d => d.status === 'new'), 'turli bosqichlar yo\'q');

      // Avtomatik kirilgan — sessiya ishlaydi
      const me = await A.call('GET', '/api/auth/me');
      assert.strictEqual(me.status, 200);
      assert.strictEqual(me.json.user.tenantId, tenantA);
    });

    await test('Kirgan foydalanuvchi qayta ro\'yxatdan o\'ta olmaydi (400), /register → /', async () => {
      const r = await A.call('POST', '/api/auth/register', { companyName: 'Ikkinchi', fullName: 'Ali Valiyev', email: `x-${stamp}@test.local`, password: PASSWORD });
      assert.strictEqual(r.status, 400);
      const page = await A.call('GET', '/register');
      assert.strictEqual(page.status, 302);
      const me = await A.call('GET', '/api/auth/me');
      assert.strictEqual(me.json.user.tenantId, tenantA, 'sessiya almashib ketdi');
    });

    await test('Takroriy email → 409', async () => {
      const C = browser();
      await C.call('GET', '/register');
      const r = await C.call('POST', '/api/auth/register', { companyName: 'Boshqa', fullName: 'Boshqa Odam', email: emailA.toUpperCase(), password: PASSWORD });
      assert.strictEqual(r.status, 409);
    });

    await test('Ikkinchi korxona (namunasiz) — birinchisining ma\'lumotini ko\'rmaydi', async () => {
      await B.call('GET', '/register');
      const r = await B.call('POST', '/api/auth/register', { companyName: 'Sinov Korxona B', fullName: 'Vali Aliyev', email: emailB, password: PASSWORD, withDemo: false });
      assert.strictEqual(r.status, 201, JSON.stringify(r.json));
      tenantB = r.json.tenant.id;
      assert.notStrictEqual(tenantB, tenantA);
      assert.strictEqual(await prisma.deal.count({ where: { tenantId: tenantB } }), 0);

      const dealsB = await B.call('GET', '/api/deals?limit=100');
      assert.strictEqual(dealsB.status, 200);
      const listB = Array.isArray(dealsB.json) ? dealsB.json : (dealsB.json.deals || dealsB.json.data || []);
      assert.strictEqual(listB.length, 0, 'B tenant A sdelkalarini ko\'rdi');
      const clientsB = await B.call('GET', '/api/clients?limit=100');
      assert.ok(!clientsB.text.includes('Aziz Karimov'), 'B tenant A mijozini ko\'rdi');

      const dealsA = await A.call('GET', '/api/deals?limit=100');
      const listA = Array.isArray(dealsA.json) ? dealsA.json : (dealsA.json.deals || dealsA.json.data || []);
      assert.ok(listA.length >= 10, 'A o\'z sdelkalarini ko\'rmadi');
      // Boshqa tenantning sdelkasiga to'g'ridan-to'g'ri kirib bo'lmaydi
      const foreign = await B.call('GET', `/api/deals/${listA[0].id}`);
      assert.ok([403, 404].includes(foreign.status), `status ${foreign.status}`);
    });

    await test('Tarif tenantdan o\'qiladi: pro → Trello 404, premium tenant → ochiq', async () => {
      const r = await A.call('GET', '/api/kanban/boards');
      assert.strictEqual(r.status, 404);
      assert.ok(/tarif/i.test(r.json && r.json.message || ''), JSON.stringify(r.json));
      const page = await A.call('GET', '/trello');
      assert.strictEqual(page.status, 404);
      // Sidebar'da ham yo'q
      const dash = await A.call('GET', '/');
      assert.strictEqual(dash.status, 200);
      assert.ok(!dash.text.includes('href="/trello"'), 'sidebar Trello havolasini ko\'rsatdi');
      // Pro'da bor modul ochiq
      const exp = await A.call('GET', '/api/expenses');
      assert.notStrictEqual(exp.status, 404);

      // Premium tenant (to'g'ridan-to'g'ri yaratilgan, JWT bilan)
      const pt = await prisma.tenant.create({ data: { name: 'Premium ' + stamp, slug: 'saas-prem-' + stamp, plan: 'premium' } });
      premiumTenantId = pt.id;
      premiumAdmin = await prisma.user.create({ data: { tenantId: pt.id, role: 'admin', email: `saas-prem-${stamp}@test.local`, fullName: 'P', password: 'x', isActive: true } });
      const tok = jwt.sign({ id: premiumAdmin.id, pv: passwordVersion(premiumAdmin.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
      const rp = await api(tok, 'GET', '/api/kanban/boards');
      assert.notStrictEqual(rp.status, 404, `premium uchun Trello yopiq: ${rp.status}`);
      assert.ok(edition.hasModule('trello', pt) && !edition.hasModule('trello', { plan: 'pro' }));
    });

    await test('Sozlamalar → Tarif bo\'limi: joriy tarif, sinov muddati, modullar', async () => {
      const r = await A.call('GET', '/settings');
      assert.strictEqual(r.status, 200);
      assert.ok(r.text.includes('id="pane-tariff"'), 'Tarif bo\'limi yo\'q');
      assert.ok(r.text.includes('kun qoldi'), 'sinov muddati ko\'rsatilmadi');
      assert.ok(r.text.includes('Standart'), 'tarif nomi yo\'q');
      assert.ok(r.text.includes('trial-banner'), 'sinov banneri yo\'q');
    });

    await test('Sinov tugadi: POST/PATCH → 402, GET va sahifalar ochiq', async () => {
      await prisma.tenant.update({ where: { id: tenantA }, data: { trialEndsAt: new Date(Date.now() - 60000) } });
      const post = await A.call('POST', '/api/deals', { productName: 'X', amount: 1 });
      assert.strictEqual(post.status, 402, JSON.stringify(post.json));
      assert.strictEqual(post.json.code, 'TRIAL_EXPIRED');
      const patch = await A.call('PATCH', '/api/settings/company', { companyName: 'Y' });
      assert.strictEqual(patch.status, 402);
      const del = await A.call('DELETE', '/api/clients/1');
      assert.strictEqual(del.status, 402);
      const get = await A.call('GET', '/api/deals?limit=1');
      assert.strictEqual(get.status, 200);
      const settings = await A.call('GET', '/settings');
      assert.strictEqual(settings.status, 200);
      assert.ok(settings.text.includes('trial-banner-expired'), 'tugagan banner yo\'q');
      assert.ok(settings.text.includes('Tugagan'), 'Tarif bo\'limida "Tugagan" yo\'q');
      // B korxona (muddati o'tmagan) yozishda davom etadi
      const okB = await B.call('POST', '/api/clients', { name: 'Yangi mijoz', phone: '+998900000001' });
      assert.ok([200, 201].includes(okB.status), `B yoza olmadi: ${okB.status} ${JSON.stringify(okB.json)}`);
    });

    await test('Sinov tugagan premium tenant: /api dan tashqaridagi yozuvchi marshrut (/plans/api) ham 402', async () => {
      await prisma.tenant.update({ where: { id: premiumTenantId }, data: { trialEndsAt: new Date(Date.now() - 60000) } });
      const tok = jwt.sign({ id: premiumAdmin.id, pv: passwordVersion(premiumAdmin.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
      const r = await api(tok, 'POST', '/plans/api', { title: 'x' });
      assert.strictEqual(r.status, 402, `status ${r.status}`);
      const r2 = await api(tok, 'POST', '/api/clients', { name: 'x' });
      assert.strictEqual(r2.status, 402);
      const r3 = await api(tok, 'GET', '/api/clients');
      assert.strictEqual(r3.status, 200);
      await prisma.tenant.update({ where: { id: premiumTenantId }, data: { trialEndsAt: null } });
      const r4 = await api(tok, 'POST', '/api/clients', { name: 'Muddatsiz mijoz', phone: '+998900000002' });
      assert.ok([200, 201].includes(r4.status), `trialEndsAt=NULL yoza olmadi: ${r4.status}`);
    });

    await test('Sinov tugagan bo\'lsa ham chiqish va qayta kirish ishlaydi', async () => {
      const out = await A.call('POST', '/api/auth/logout');
      assert.strictEqual(out.status, 200);
      const me = await A.call('GET', '/api/auth/me');
      assert.strictEqual(me.status, 401);
      const cap = await A.call('GET', '/api/auth/captcha');
      assert.strictEqual(cap.status, 200);
      const m = /^(\d+) ([+-]) (\d+)$/.exec(cap.json.question);
      const answer = m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);
      const login = await A.call('POST', '/api/auth/login', { email: emailA, password: PASSWORD, captchaAnswer: answer });
      assert.strictEqual(login.status, 200, JSON.stringify(login.json));
      const me2 = await A.call('GET', '/api/auth/me');
      assert.strictEqual(me2.json.user.tenantId, tenantA);
    });

    await test('Tarifi noma\'lum tenant build tarifiga (EDITION) tushadi', async () => {
      assert.strictEqual(edition.planOf({ plan: 'legacy' }), edition.EDITION);
      assert.strictEqual(edition.planOf(null), edition.EDITION);
      assert.strictEqual(edition.planOf('basic'), 'basic');
      assert.deepStrictEqual(edition.modulesFor('basic'), edition.__EDITION_MODULES.basic);
      const info = edition.planInfo({ plan: 'pro', trialEndsAt: null, isDemo: false });
      assert.strictEqual(info.trialExpired, false);
      assert.ok(info.modules.find(x => x.key === 'ai' && x.enabled === false));
    });
  } finally {
    if (server) server.kill();
    await deleteTenant(tenantA);
    await deleteTenant(tenantB);
    await deleteTenant(premiumTenantId);
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta SaaS ro'yxat testi yiqildi`);
}

module.exports = runSaasRegistrationTests;

if (require.main === module) {
  runSaasRegistrationTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
