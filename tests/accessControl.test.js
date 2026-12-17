/**
 * XAVFSIZLIK REGRESSIYA TESTLARI — kirish nazorati (IDOR) va autentifikatsiya.
 *
 * Haqiqiy serverni alohida portda ishga tushiradi va ikki operator
 * (A va B) nomidan HTTP so'rov yuboradi: A hech qachon B ning sdelkasini
 * ko'rmasligi, o'zgartirmasligi va integratsiya sirlarini olmasligi kerak.
 * Ichki audit (docs/audit/FINDINGS.md) topilmalarining har biri uchun
 * kamida bitta tekshiruv bor — tuzatish keyinchalik buzilsa, test yiqiladi.
 *
 * Test ma'lumotlari alohida tenant ichida yaratiladi va oxirida o'chiriladi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');

const PORT = 3097;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development' },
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

async function api(token, method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (_) { /* bo'sh javob */ }
  return { status: res.status, json };
}

async function runAccessControlTests() {
  console.log('\n==================================================');
  console.log('🔐 RUNNING ACCESS-CONTROL / AUTH REGRESSION TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { name: 'ACL test ' + stamp, slug: 'acl-test-' + stamp } });
  const tenantId = tenant.id;
  const access = JSON.stringify({
    sections: ['nasiya', 'trello'],
    actions: ['tasks.create', 'tasks.edit', 'tasks.delete', 'deals.edit', 'nasiya.edit', 'trello.create']
  });
  const mk = (n, role) => prisma.user.create({ data: {
    tenantId, role, email: `acl-${n}-${stamp}@test.local`, fullName: `ACL ${n}`,
    password: 'x', isActive: true, allowedSections: role === 'operator' ? access : null
  } });
  const admin = await mk('admin', 'admin');
  const opA = await mk('a', 'operator');
  const opB = await mk('b', 'operator');
  await prisma.companySettings.create({ data: { tenantId, wazzupApiKey: 'SECRET-WAZZUP-' + stamp, aiGeminiKey: 'SECRET-GEMINI-' + stamp } });
  const pipeline = await prisma.pipeline.create({ data: { tenantId, name: 'ACL', isDefault: true } });
  const stage = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: pipeline.id, name: 'Yangi', order: 1 } });
  const dealB = await prisma.deal.create({ data: { tenantId, stageId: stage.id, managerId: opB.id, productName: 'B-SECRET-DEAL', amount: 1000 } });
  const dealA = await prisma.deal.create({ data: { tenantId, stageId: stage.id, managerId: opA.id, productName: 'A-DEAL', amount: 500 } });
  const noteB = await prisma.activityLog.create({ data: { tenantId, dealId: dealB.id, userId: opB.id, action: "Izoh qo'shildi", details: 'B izohi' } });
  const taskB = await prisma.task.create({ data: { tenantId, title: 'B vazifasi alpha', assignedToId: opB.id, dealId: dealB.id } });

  const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const tA = sign(opA), tAdmin = sign(admin);

  let server;
  try {
    server = await startServer();

    await test('AC: operator A begona sdelkani ochmaydi (GET /api/deals/:id)', async () => {
      const r = await api(tA, 'GET', `/api/deals/${dealB.id}`);
      assert.ok([403, 404].includes(r.status), `status ${r.status}`);
    });
    await test('AC-03: ?page=0.5 xatosi filtrsiz ro\'yxat qaytarmaydi', async () => {
      for (const q of ['?page=0.5', '?page=1&limit=1.5', '?page=-1']) {
        const r = await api(tA, 'GET', `/api/deals${q}`);
        const list = Array.isArray(r.json) ? r.json : (r.json && (r.json.deals || r.json.data)) || [];
        assert.ok(!JSON.stringify(list).includes('B-SECRET-DEAL'), `${q} B sdelkasini qaytardi`);
      }
    });
    await test('AC-01: begona sdelkaga vazifa ilib "egallab bo\'lmaydi"', async () => {
      const r = await api(tA, 'POST', '/api/tasks', { title: 'hijack', dealId: dealB.id });
      assert.strictEqual(r.status, 404);
      const after = await api(tA, 'GET', `/api/deals/${dealB.id}`);
      assert.ok([403, 404].includes(after.status));
    });
    await test('AC-01: stageId deals.change_stage ruxsatisiz rad etiladi', async () => {
      const r = await api(tA, 'POST', '/api/tasks', { title: 't', dealId: dealA.id, stageId: stage.id });
      assert.strictEqual(r.status, 403);
    });
    await test('XSS: vazifa dueTime/priority erkin satr qabul qilinmaydi', async () => {
      const r1 = await api(tA, 'POST', '/api/tasks', { title: 't', dueTime: '<img src=x onerror=alert(1)>' });
      const r2 = await api(tA, 'POST', '/api/tasks', { title: 't', priority: 'x" onmouseover="alert(1)' });
      assert.strictEqual(r1.status, 400); assert.strictEqual(r2.status, 400);
    });
    await test('AC-02: begona sdelka ichki resurslari (activity/installments/ai-insights)', async () => {
      for (const [m, u, b] of [
        ['GET', `/api/deals/${dealB.id}/activity`],
        ['POST', `/api/deals/${dealB.id}/activity`, { details: 'x' }],
        ['DELETE', `/api/deals/${dealB.id}/activity/${noteB.id}`],
        ['GET', `/api/deals/${dealB.id}/installments`],
        ['POST', `/api/deals/${dealB.id}/installments`, { installments: [] }],
        ['GET', `/api/deals/${dealB.id}/ai-insights`]
      ]) {
        const r = await api(tA, m, u, b);
        assert.strictEqual(r.status, 404, `${m} ${u} → ${r.status}`);
      }
      assert.ok(await prisma.activityLog.findUnique({ where: { id: noteB.id } }), 'B izohi o\'chib ketgan');
    });
    await test('F-18: begona vazifani o\'qish/tahrirlash/o\'chirish (IDOR)', async () => {
      for (const [m, u, b] of [
        ['GET', `/api/tasks/${taskB.id}`],
        ['PATCH', `/api/tasks/${taskB.id}`, { title: 'x' }],
        ['PATCH', `/api/tasks/${taskB.id}/complete`, {}],
        ['DELETE', `/api/tasks/${taskB.id}`]
      ]) {
        const r = await api(tA, m, u, b);
        assert.strictEqual(r.status, 404, `${m} ${u} → ${r.status}`);
      }
    });
    await test('AC-04: kanban ?search= egalik filtrini olib tashlamaydi', async () => {
      const r = await api(tA, 'GET', '/api/kanban/tasks?search=alpha');
      assert.ok(!JSON.stringify(r.json || '').includes('B vazifasi'), 'B vazifasi qaytdi');
    });
    await test('SEC-01: operator integratsiya sirlarini olmaydi', async () => {
      const r = await api(tA, 'GET', '/api/settings/company');
      assert.strictEqual(r.status, 200);
      const s = JSON.stringify(r.json);
      assert.ok(!s.includes('SECRET-'), 'sir qaytdi');
      assert.strictEqual(r.json.instagramConnected, true);
    });
    await test('SEC-01: admin ham sir QIYMATINI olmaydi (faqat has_ bayroq)', async () => {
      const r = await api(tAdmin, 'GET', '/api/settings/company');
      assert.ok(!JSON.stringify(r.json).includes('SECRET-'));
      assert.strictEqual(r.json.has_aiGeminiKey, true);
    });
    await test('AUTH-06: oxirgi admin o\'zini pasaytira/o\'chira olmaydi', async () => {
      const r1 = await api(tAdmin, 'PATCH', `/api/settings/users/${admin.id}`, { role: 'operator' });
      const r2 = await api(tAdmin, 'PATCH', `/api/settings/users/${admin.id}`, { isActive: false });
      assert.strictEqual(r1.status, 400); assert.strictEqual(r2.status, 400);
      const r3 = await api(tAdmin, 'POST', '/api/settings/users', { email: `x-${stamp}@t.local`, role: 'superuser' });
      assert.strictEqual(r3.status, 400);
    });
    await test('AUTH-02/03: emergency endpoint\'lar mavjud emas', async () => {
      const r1 = await api(tAdmin, 'POST', '/api/auth/emergency-wipe', {});
      const r2 = await fetch(`${BASE}/api/auth/emergency-reset?token=x`);
      assert.strictEqual(r1.status, 404); assert.strictEqual(r2.status, 404);
    });
    await test('F-09: status=won ruxsatsiz, sdelkani boshqaga o\'tkazish, sanani surish rad etiladi', async () => {
      const r1 = await api(tA, 'PATCH', `/api/deals/${dealA.id}`, { status: 'won' });
      const r2 = await api(tA, 'PATCH', `/api/deals/${dealA.id}`, { managerId: opB.id });
      const r3 = await api(tA, 'PATCH', `/api/deals/${dealA.id}`, { createdAt: '2020-01-01T00:00:00.000Z' });
      assert.strictEqual(r1.status, 403, 'status'); assert.strictEqual(r2.status, 403, 'managerId'); assert.strictEqual(r3.status, 403, 'createdAt');
      const fresh = await prisma.deal.findUnique({ where: { id: dealA.id } });
      assert.notStrictEqual(fresh.status, 'won'); assert.strictEqual(fresh.managerId, opA.id);
    });
    await test('F-09: o\'zgarmagan qiymatlar bilan oddiy tahrir ishlaydi', async () => {
      const cur = await prisma.deal.findUnique({ where: { id: dealA.id } });
      const r = await api(tA, 'PATCH', `/api/deals/${dealA.id}`, {
        productName: 'A-DEAL', status: cur.status, managerId: opA.id, createdAt: cur.createdAt.toISOString().slice(0, 16) + ':00.000Z'
      });
      assert.ok(r.status < 300, `status ${r.status} ${JSON.stringify(r.json)}`);
    });
    await test('AUTH-05: versiyasiz (eski formatdagi) JWT rad etiladi', async () => {
      const legacy = jwt.sign({ id: opA.id, passwordHash: opA.password }, process.env.JWT_SECRET, { expiresIn: '10m' });
      const r = await api(legacy, 'GET', '/api/settings/company');
      assert.strictEqual(r.status, 401);
    });
    await test('AUTH-05: parol o\'zgargach eski JWT bekor bo\'ladi', async () => {
      const before = sign(opB);
      assert.strictEqual((await api(before, 'GET', '/api/settings/company')).status, 200);
      await prisma.user.update({ where: { id: opB.id }, data: { password: 'changed-' + stamp } });
      assert.strictEqual((await api(before, 'GET', '/api/settings/company')).status, 401);
    });
    await test('AUTH-04: captcha\'siz to\'g\'ridan-to\'g\'ri login rad etiladi', async () => {
      const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: admin.email, password: 'x' }) });
      assert.strictEqual(r.status, 400);
    });
    await test('WS-01: soxta session cookie bilan WebSocket ulanmaydi', async () => {
      const WebSocket = require('ws');
      const code = await new Promise((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/`, { headers: { Cookie: '__selo_sid=s:fake.sig', Origin: BASE } });
        ws.on('close', (c) => resolve(c));
        ws.on('unexpected-response', (_q, res) => resolve(res.statusCode));
        ws.on('error', () => {});
        // Ulanish 2 soniyada yopilmasa — soxta cookie QABUL qilingan (zaiflik)
        setTimeout(() => { ws.terminate(); resolve('open'); }, 2000);
      });
      assert.ok([1008, 401].includes(code), `code ${code}`);
    });
    await test('CORS-01: prefiksli soxta domen CORS ruxsatini olmaydi', async () => {
      const r = await fetch(`${BASE}/login`, { headers: { Origin: 'https://selo.uz.evil.com' } });
      assert.strictEqual(r.headers.get('access-control-allow-origin'), null);
    });
  } finally {
    if (server) server.kill();
    await prisma.activityLog.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.task.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.deal.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta xavfsizlik testi yiqildi`);
}

module.exports = runAccessControlTests;

if (require.main === module) {
  runAccessControlTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
