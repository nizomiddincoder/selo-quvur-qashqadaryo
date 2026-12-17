/**
 * SMS RASSILKA (Eskiz.uz) TESTLARI
 *
 * tests/accessControl2.test.js bilan bir xil uslub: haqiqiy server alohida
 * portda ishga tushadi, alohida tenant ichida admin va operatorlar
 * yaratiladi. Haqiqiy Eskiz o'rniga shu fayl ichida kichik mahalliy HTTP
 * "soxta Eskiz" (mock) ko'tariladi va serverga ESKIZ_BASE_URL orqali
 * beriladi — hech qanday haqiqiy SMS ketmaydi.
 *
 * Tekshiriladi: sirlar (parol/token) GET'da qaytmaydi; sms.campaign'siz
 * operator — 403; preview voz kechganlarni chiqaradi va raqamlarni
 * takrorlamaydi; rassilka mock'ka o'zgaruvchilari to'ldirilgan matn bilan
 * yetadi; callback noto'g'ri token bilan hech narsani o'zgartirmaydi,
 * to'g'risi bilan "delivered"; bitta SMS telefonni tekshiradi; begona
 * tenant rassilkasi — 404; 401 bo'lsa qayta login.
 *
 * Modul tarifda yo'q bo'lsa (masalan Premium) — marshrutlar 404 qaytarishi
 * tekshiriladi va test shu bilan tugaydi.
 *
 * Test ma'lumotlari oxirida o'chiriladi.
 */
require('dotenv').config();
const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { hasModule } = require('../src/config/edition');

const PORT = 3093;
const BASE = `http://127.0.0.1:${PORT}`;

// ── Soxta Eskiz ─────────────────────────────────────────────────
function startEskizMock() {
  const state = {
    email: 'good@eskiz.test', password: 'good-secret',
    token: null, tokenSeq: 0, logins: 0,
    sends: [], batches: [], balance: 12345
  };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let body = {};
      const ct = String(req.headers['content-type'] || '');
      try {
        body = ct.includes('application/json') ? JSON.parse(raw || '{}')
          : Object.fromEntries(new URLSearchParams(raw));
      } catch (_) { body = {}; }
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const authed = () => state.token && req.headers.authorization === `Bearer ${state.token}`;
      const url = req.url.replace(/\?.*$/, '');

      if (req.method === 'POST' && url === '/auth/login') {
        state.logins++;
        if (body.email === state.email && body.password === state.password) {
          state.token = `TOKEN-${++state.tokenSeq}-SECRETVALUE`;
          return send(200, { message: 'token_generated', data: { token: state.token }, token_type: 'bearer' });
        }
        return send(401, { message: 'Invalid credentials' });
      }
      if (!authed()) return send(401, { message: 'Unauthenticated.' });
      if (req.method === 'GET' && url === '/user/get-limit') return send(200, { data: { balance: state.balance } });
      if (req.method === 'POST' && url === '/message/sms/send') {
        if (String(body.message || '').includes('MODERATSIYA')) {
          return send(400, { message: 'Этот смс текст еще не прошел модерацию', status: 'error' });
        }
        state.sends.push(body);
        return send(200, { id: `esk-${state.sends.length}-${Date.now()}`, status: 'waiting', message: 'Waiting for SMS provider' });
      }
      if (req.method === 'POST' && url === '/message/sms/send-batch') {
        if (state.batchMode === 'reject') return send(422, { message: 'Validation error' });
        if (state.batchMode === 'balance') return send(400, { message: 'Недостаточно средств на балансе', status: 'error' });
        state.batches.push(body);
        return send(200, { id: `batch-${state.batches.length}`, status: (body.messages || []).map(() => 'waiting'), message: 'Waiting for SMS provider' });
      }
      return send(404, { message: 'not found' });
    });
  });
  return new Promise(resolve => srv.listen(0, '127.0.0.1', () => resolve({ srv, state, url: `http://127.0.0.1:${srv.address().port}` })));
}

function startServer(eskizUrl) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: {
        ...process.env, PORT: String(PORT), NODE_ENV: 'development',
        ESKIZ_BASE_URL: eskizUrl,
        SMS_BATCH_DELAY_MS: '20',
        // Testdagi server boshqa (haqiqiy) tenantlarning tugallanmagan
        // rassilkalarini mock'ka "yuborib" qo'ymasin
        SMS_RESUME_ON_START: 'false'
      },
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
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* JSON emas */ }
  return { status: res.status, json, text };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

async function runSmsTests() {
  console.log('\n==================================================');
  console.log('📨 RUNNING SMS (ESKIZ) MODULE TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { name: 'SMS test ' + stamp, slug: 'sms-test-' + stamp } });
  const tenant2 = await prisma.tenant.create({ data: { name: 'SMS test2 ' + stamp, slug: 'sms-test2-' + stamp } });
  const tenantId = tenant.id;

  const mk = (tid, n, role, access) => prisma.user.create({ data: {
    tenantId: tid, role, email: `sms-${n}-${stamp}@test.local`, fullName: `SMS ${n}`,
    password: 'x', isActive: true, allowedSections: access || null
  } });
  const admin = await mk(tenantId, 'admin', 'admin');
  // SMS bo'limi bor, lekin rassilka/yuborish amallari YO'Q
  const opNo = await mk(tenantId, 'opno', 'operator', JSON.stringify({ sections: ['sms'], actions: [] }));
  // Rassilka va bitta SMS huquqi bor (egalik qoidasi tekshiriladi)
  const opYes = await mk(tenantId, 'opyes', 'operator', JSON.stringify({ sections: ['sms'], actions: ['sms.campaign', 'sms.send'] }));
  const opOther = await mk(tenantId, 'opother', 'operator', JSON.stringify({ sections: [], actions: [] }));
  const admin2 = await mk(tenant2.id, 'admin2', 'admin');

  const pipeline = await prisma.pipeline.create({ data: { tenantId, name: 'SMS', isDefault: true } });
  const stage = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: pipeline.id, name: 'Yangi', order: 1, kind: 'new' } });

  const sfx = String(stamp).slice(-4);
  const cAli = await prisma.client.create({ data: { tenantId, name: 'Ali', phone: `+99890${sfx}001`, city: 'Toshkent' } });
  const cVali = await prisma.client.create({ data: { tenantId, name: 'Vali', phone: `90${sfx}002`, city: 'Samarqand' } });
  const cOpt = await prisma.client.create({ data: { tenantId, name: 'OptOut', phone: `99890${sfx}003`, smsOptOut: true } });
  const cDup = await prisma.client.create({ data: { tenantId, name: 'Dublikat', phone: `998 90 ${sfx} 001` } });
  await prisma.client.create({ data: { tenantId, name: 'Yaroqsiz', phone: '12345' } });
  // Vali'ning sdelkasi BOSHQA operatorga biriktirilgan — opYes bosqich filtri bilan uni ko'rmasligi kerak
  await prisma.deal.create({ data: { tenantId, stageId: stage.id, managerId: opOther.id, clientId: cVali.id, productName: 'SMS-DEAL', source: 'instagram' } });
  const foreignCampaign = await prisma.smsCampaign.create({ data: { tenantId: tenant2.id, name: 'Begona', text: 'x', filter: '{}', status: 'draft' } });

  const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const tAdmin = sign(admin), tNo = sign(opNo), tYes = sign(opYes), tAdmin2 = sign(admin2);

  let server, mock;
  try {
    mock = await startEskizMock();
    server = await startServer(mock.url);

    // Label'li blok: modul yo'q bo'lsa 404 tekshiruvidan keyin qolgan
    // testlar o'tkazib yuboriladi, lekin finally (tozalash) va natija qatori saqlanadi.
    suite: {
    if (!hasModule('sms')) {
      await test('Tarifda SMS moduli yo\'q — barcha /api/sms marshrutlari 404', async () => {
        const checks = [
          ['GET', '/api/sms/settings'], ['PATCH', '/api/sms/settings', {}], ['POST', '/api/sms/preview', { text: 'x' }],
          ['GET', '/api/sms/campaigns'], ['POST', '/api/sms/send', { phone: '901234567', text: 'x' }],
          ['POST', '/api/sms/callback/anything', { status: 'DELIVRD' }]
        ];
        for (const [m, u, b] of checks) {
          const r = await api(u.includes('callback') ? null : tAdmin, m, u, b);
          assert.strictEqual(r.status, 404, `${m} ${u} → ${r.status}`);
        }
        assert.strictEqual(mock.state.logins, 0, 'Eskiz chaqirilmasligi kerak edi');
      });
      break suite;
    }

    // ── Sozlamalar ──
    await test('Sozlamalar: saqlash login qiladi, GET parol/tokenni QAYTARMAYDI', async () => {
      const s0 = await api(tAdmin, 'GET', '/api/sms/settings');
      assert.strictEqual(s0.status, 200);
      assert.strictEqual(s0.json.connected, false);
      const p = await api(tAdmin, 'PATCH', '/api/sms/settings', { email: mock.state.email, password: mock.state.password, sender: '4546' });
      assert.strictEqual(p.status, 200, p.text);
      assert.strictEqual(p.json.connected, true, p.text);
      const g = await api(tAdmin, 'GET', '/api/sms/settings?balance=1');
      assert.strictEqual(g.status, 200);
      assert.strictEqual(g.json.connected, true);
      assert.strictEqual(g.json.has_password, true);
      assert.strictEqual(g.json.balance, 12345);
      assert.ok(!('password' in g.json) && !('eskizPassword' in g.json) && !('token' in g.json) && !('eskizToken' in g.json));
      for (const r of [p, g]) {
        assert.ok(!r.text.includes(mock.state.password), 'parol javobda qaytdi');
        assert.ok(!r.text.includes('SECRETVALUE'), 'token javobda qaytdi');
      }
      // /api/settings ham sirni bermasligi kerak (umumiy sozlamalar)
      const all = await api(tAdmin, 'GET', '/api/settings');
      assert.ok(!all.text.includes(mock.state.password) && !all.text.includes('SECRETVALUE'), '/api/settings sirni qaytardi');
    });

    await test('Sozlamalar: validatsiya (sender, email turi) va admin bo\'lmagan — 403', async () => {
      const bad = await api(tAdmin, 'PATCH', '/api/sms/settings', { sender: 'bad sender!' });
      assert.strictEqual(bad.status, 400);
      const badType = await api(tAdmin, 'PATCH', '/api/sms/settings', { email: { x: 1 } });
      assert.strictEqual(badType.status, 400);
      const op = await api(tYes, 'GET', '/api/sms/settings');
      assert.strictEqual(op.status, 403);
      const opPatch = await api(tYes, 'PATCH', '/api/sms/settings', { email: 'hijack@x.uz' });
      assert.strictEqual(opPatch.status, 403);
    });

    await test('Sozlamalar: noto\'g\'ri parol → ulanmaydi; bo\'sh parol saqlanganini qoldiradi', async () => {
      const w = await api(tAdmin, 'PATCH', '/api/sms/settings', { email: mock.state.email, password: 'wrong' });
      assert.strictEqual(w.status, 200);
      assert.strictEqual(w.json.connected, false);
      assert.ok(w.json.loginError, 'loginError yo\'q');
      const ok = await api(tAdmin, 'PATCH', '/api/sms/settings', { email: mock.state.email, password: mock.state.password });
      assert.strictEqual(ok.json.connected, true, ok.text);
      const keep = await api(tAdmin, 'PATCH', '/api/sms/settings', { email: mock.state.email, password: '' });
      assert.strictEqual(keep.json.connected, true, 'bo\'sh parol saqlangan parolni o\'chirdi');
      assert.strictEqual(keep.json.has_password, true);
    });

    // ── Ruxsatlar ──
    await test('sms.campaign\'siz operator: preview / rassilka → 403', async () => {
      const r1 = await api(tNo, 'POST', '/api/sms/preview', { filter: {}, text: 'Salom' });
      const r2 = await api(tNo, 'POST', '/api/sms/campaigns', { name: 'x', text: 'y', filter: {} });
      const r3 = await api(tNo, 'GET', '/api/sms/campaigns');
      const r4 = await api(tNo, 'POST', '/api/sms/send', { phone: '901234567', text: 'x' });
      for (const r of [r1, r2, r3, r4]) assert.strictEqual(r.status, 403, `status ${r.status}`);
    });

    // ── Preview ──
    await test('Preview: voz kechgan chiqariladi, takroriy raqam bitta, yaroqsiz raqam yo\'q', async () => {
      const r = await api(tAdmin, 'POST', '/api/sms/preview', { filter: {}, text: 'Salom {ism}' });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.count, 2, `count ${r.json.count}`);
      const names = r.json.sample.map(s => s.name).sort();
      assert.deepStrictEqual(names, ['Ali', 'Vali']);
      assert.ok(!names.includes(cOpt.name) && !names.includes(cDup.name));
      assert.ok(r.json.sample.every(s => /^\*\*\*\d{4}$/.test(s.phone)), 'telefon niqoblanmagan');
      assert.ok(r.json.sample.some(s => s.text === 'Salom Ali'));
      assert.strictEqual(r.json.segments, 1);
      const cyr = await api(tAdmin, 'POST', '/api/sms/preview', { filter: {}, text: 'Ж'.repeat(71) });
      assert.strictEqual(cyr.json.segments, 2, 'UCS-2 segment hisobi');
      const bad = await api(tAdmin, 'POST', '/api/sms/preview', { filter: { stageIds: 'x' }, text: 'a' });
      assert.strictEqual(bad.status, 400);
      const long = await api(tAdmin, 'POST', '/api/sms/preview', { filter: {}, text: 'a'.repeat(1001) });
      assert.strictEqual(long.status, 400);
    });

    await test('Preview: bosqich filtri egalik qoidasiga bo\'ysunadi', async () => {
      const f = { stageIds: [stage.id] };
      const op = await api(tYes, 'POST', '/api/sms/preview', { filter: f, text: 'x' });
      assert.strictEqual(op.status, 200, op.text);
      assert.strictEqual(op.json.count, 0, 'operator begona sdelka mijozini ko\'rdi');
      const adm = await api(tAdmin, 'POST', '/api/sms/preview', { filter: f, text: 'x' });
      assert.strictEqual(adm.json.count, 1);
      const src = await api(tAdmin, 'POST', '/api/sms/preview', { filter: { sources: ['instagram'], cities: ['samarqand'] }, text: 'x' });
      assert.strictEqual(src.json.count, 1);
    });

    // ── Rassilka ──
    let campaignId;
    await test('Rassilka: mock\'ka o\'zgaruvchilar to\'ldirilgan matn bilan, har raqamga bir marta', async () => {
      const c = await api(tAdmin, 'POST', '/api/sms/campaigns', { name: 'Test rassilka', text: 'Salom {ism}, {shahar}!', filter: {} });
      assert.strictEqual(c.status, 201, c.text);
      campaignId = c.json.campaign.id;
      assert.strictEqual(c.json.campaign.status, 'draft');
      const s = await api(tAdmin, 'POST', `/api/sms/campaigns/${campaignId}/send`);
      assert.strictEqual(s.status, 202, s.text);
      const again = await api(tAdmin, 'POST', `/api/sms/campaigns/${campaignId}/send`);
      assert.strictEqual(again.status, 409, 'qayta yuborish bloklanmadi');

      const done = await waitFor(async () => {
        const d = await api(tAdmin, 'GET', `/api/sms/campaigns/${campaignId}`);
        return d.json && ['done', 'failed'].includes(d.json.campaign.status) ? d.json : null;
      });
      assert.ok(done, 'rassilka yakunlanmadi');
      assert.strictEqual(done.campaign.status, 'done');
      assert.strictEqual(done.campaign.total, 2);
      assert.strictEqual(done.campaign.sent, 2);

      const sentMsgs = mock.state.batches.flatMap(b => b.messages || []).concat(mock.state.sends.map(x => ({ to: x.mobile_phone, text: x.message })));
      const texts = sentMsgs.map(m => m.text).sort();
      assert.deepStrictEqual(texts, ['Salom Ali, Toshkent!', 'Salom Vali, Samarqand!']);
      const phones = sentMsgs.map(m => String(m.to));
      assert.strictEqual(new Set(phones).size, phones.length, 'bitta raqamga ikki marta yuborildi');
      assert.ok(phones.every(p => /^998\d{9}$/.test(p)), 'raqam formati');
      assert.ok(mock.state.batches.every(b => b.from === '4546'), 'sender');
      const again2 = await api(tAdmin, 'POST', `/api/sms/campaigns/${campaignId}/send`);
      assert.strictEqual(again2.status, 409);
    });

    await test('Callback: noto\'g\'ri token — o\'zgarmaydi; to\'g\'ri token — delivered', async () => {
      const msg = await prisma.smsMessage.findFirst({ where: { campaignId, tenantId }, orderBy: { id: 'asc' } });
      assert.ok(msg && msg.providerId, 'providerId yo\'q');
      assert.strictEqual(msg.status, 'sent');
      const wrong = await api(null, 'POST', '/api/sms/callback/not-a-real-token', { user_sms_id: msg.providerId, status: 'DELIVRD' });
      assert.strictEqual(wrong.status, 200);
      // Begona tenant tokeni bilan ham — xabar shu tenantda qidiriladi
      const other = await api(null, 'POST', `/api/sms/callback/${tenant2.webhookToken}`, { user_sms_id: msg.providerId, status: 'DELIVRD' });
      assert.strictEqual(other.status, 200);
      await sleep(600);
      assert.strictEqual((await prisma.smsMessage.findUnique({ where: { id: msg.id } })).status, 'sent', 'noto\'g\'ri token holatni o\'zgartirdi');

      const ok = await api(null, 'POST', `/api/sms/callback/${tenant.webhookToken}`, { user_sms_id: msg.providerId, status: 'DELIVRD', status_date: '2026-10-06 10:00:00' });
      assert.strictEqual(ok.status, 200);
      const delivered = await waitFor(async () => (await prisma.smsMessage.findUnique({ where: { id: msg.id } })).status === 'delivered');
      assert.ok(delivered, 'delivered bo\'lmadi');
      const counted = await waitFor(async () => (await prisma.smsCampaign.findUnique({ where: { id: campaignId } })).delivered === 1, 6000);
      assert.ok(counted, 'kampaniya hisoblagichi yangilanmadi');
      // Noma'lum ID — e'tiborsiz, 200
      const unk = await api(null, 'POST', `/api/sms/callback/${tenant.webhookToken}`, { message_id: 'nope', status: 'DELIVRD' });
      assert.strictEqual(unk.status, 200);
    });

    // ── Bitta SMS ──
    await test('Bitta SMS: telefon tekshiriladi, yuborilgan yozuv tarixda', async () => {
      const bad = await api(tYes, 'POST', '/api/sms/send', { phone: '12345', text: 'Salom' });
      assert.strictEqual(bad.status, 400);
      const badType = await api(tYes, 'POST', '/api/sms/send', { phone: '901234567', text: { x: 1 } });
      assert.strictEqual(badType.status, 400);
      const foreignPhone = await api(tYes, 'POST', '/api/sms/send', { phone: '+7 912 345 67 89', text: 'x' });
      assert.strictEqual(foreignPhone.status, 400);
      const before = mock.state.sends.length;
      const ok = await api(tYes, 'POST', '/api/sms/send', { phone: '+998 90 111 22 33', text: 'Salom' });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(mock.state.sends.length, before + 1);
      assert.strictEqual(mock.state.sends[before].mobile_phone, '998901112233');
      const byClient = await api(tYes, 'POST', '/api/sms/send', { clientId: cAli.id, text: 'Hurmatli {ism}' });
      assert.strictEqual(byClient.status, 200, byClient.text);
      assert.strictEqual(mock.state.sends[before + 1].message, 'Hurmatli Ali');
      const h = await api(tYes, 'GET', '/api/sms/messages');
      assert.strictEqual(h.status, 200);
      assert.ok(h.json.messages.length >= 2);
    });

    await test('Eskiz xatolari: moderatsiya — tushunarli xabar; 401 — qayta login', async () => {
      const mod = await api(tAdmin, 'POST', '/api/sms/send', { phone: '901112233', text: 'MODERATSIYA test' });
      assert.strictEqual(mod.status, 502, mod.text);
      assert.ok(/moderatsiya/i.test(mod.json.message), mod.json.message);
      const rec = await prisma.smsMessage.findFirst({ where: { tenantId, text: 'MODERATSIYA test' } });
      assert.strictEqual(rec.status, 'failed');

      const loginsBefore = mock.state.logins;
      mock.state.token = 'REVOKED'; // Eskiz tokenni bekor qildi
      const r = await api(tAdmin, 'POST', '/api/sms/send', { phone: '901112233', text: 'Qayta login' });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(mock.state.logins, loginsBefore + 1, 'qayta login bo\'lmadi');
    });

    // ── Tenant izolyatsiyasi ──
    await test('Begona tenant rassilkasi → 404 (ko\'rish, yuborish, bekor qilish)', async () => {
      for (const [m, u] of [['GET', ''], ['POST', '/send'], ['POST', '/cancel']]) {
        const r = await api(tAdmin, m, `/api/sms/campaigns/${foreignCampaign.id}${u}`);
        assert.strictEqual(r.status, 404, `${m} ${u} → ${r.status}`);
      }
      assert.strictEqual((await prisma.smsCampaign.findUnique({ where: { id: foreignCampaign.id } })).status, 'draft');
      const list = await api(tAdmin2, 'GET', '/api/sms/campaigns');
      assert.ok(!JSON.stringify(list.json).includes('Test rassilka'), 'begona tenant rassilkasi ko\'rindi');
      const msgs = await api(tAdmin2, 'GET', '/api/sms/messages');
      assert.strictEqual(msgs.json.messages.length, 0);
    });

    await test('Opt-out: mijoz rassilkadan chiqariladi; noto\'g\'ri tur → 400', async () => {
      const bad = await api(tAdmin, 'POST', '/api/sms/opt-out', { clientId: cVali.id, optOut: 'yes' });
      assert.strictEqual(bad.status, 400);
      const foreign = await api(tAdmin2, 'POST', '/api/sms/opt-out', { clientId: cVali.id, optOut: true });
      assert.strictEqual(foreign.status, 404);
      const ok = await api(tAdmin, 'POST', '/api/sms/opt-out', { clientId: cVali.id, optOut: true });
      assert.strictEqual(ok.status, 200);
      const p = await api(tAdmin, 'POST', '/api/sms/preview', { filter: {}, text: 'x' });
      assert.strictEqual(p.json.count, 1);
    });

    await test('Batch rad etilsa — har biri alohida yuboriladi; balans yo\'q — rassilka failed', async () => {
      await prisma.client.update({ where: { id: cVali.id }, data: { smsOptOut: false } });
      const waitDone = (id) => waitFor(async () => {
        const d = await api(tAdmin, 'GET', `/api/sms/campaigns/${id}`);
        return d.json && ['done', 'failed'].includes(d.json.campaign.status) ? d.json : null;
      });
      mock.state.batchMode = 'reject';
      const before = mock.state.sends.length;
      const c1 = await api(tAdmin, 'POST', '/api/sms/campaigns', { name: 'Fallback', text: 'Fallback {ism}', filter: {} });
      assert.strictEqual((await api(tAdmin, 'POST', `/api/sms/campaigns/${c1.json.campaign.id}/send`)).status, 202);
      const d1 = await waitDone(c1.json.campaign.id);
      assert.ok(d1, 'yakunlanmadi');
      assert.strictEqual(d1.campaign.status, 'done');
      assert.strictEqual(d1.campaign.sent, 2);
      assert.deepStrictEqual(mock.state.sends.slice(before).map(x => x.message).sort(), ['Fallback Ali', 'Fallback Vali']);

      mock.state.batchMode = 'balance';
      const c2 = await api(tAdmin, 'POST', '/api/sms/campaigns', { name: 'Balans', text: 'Balans', filter: {} });
      await api(tAdmin, 'POST', `/api/sms/campaigns/${c2.json.campaign.id}/send`);
      const d2 = await waitDone(c2.json.campaign.id);
      mock.state.batchMode = null;
      assert.ok(d2, 'yakunlanmadi');
      assert.strictEqual(d2.campaign.status, 'failed');
      assert.strictEqual(d2.campaign.failed, 2);
      assert.ok(d2.messages.every(m => /balans|mablag/i.test(m.error || '')), 'xato matni tushunarsiz');
    });

    await test('Bekor qilish: qoralama → cancelled, keyin yuborib bo\'lmaydi', async () => {
      const c = await api(tAdmin, 'POST', '/api/sms/campaigns', { name: 'Bekor', text: 'x', filter: {} });
      const id = c.json.campaign.id;
      const cancel = await api(tAdmin, 'POST', `/api/sms/campaigns/${id}/cancel`);
      assert.strictEqual(cancel.status, 200);
      assert.strictEqual(cancel.json.campaign.status, 'cancelled');
      const s = await api(tAdmin, 'POST', `/api/sms/campaigns/${id}/send`);
      assert.strictEqual(s.status, 409);
    });
    } // suite
  } finally {
    if (server) server.kill();
    if (mock) mock.srv.close();
    const tids = [tenantId, tenant2.id];
    const userIds = [admin.id, opNo.id, opYes.id, opOther.id, admin2.id];
    await prisma.smsMessage.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.smsCampaign.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.deal.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.client.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId: { in: tids } } }).catch(() => {});
    for (const id of tids) await prisma.tenant.delete({ where: { id } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta SMS testi yiqildi`);
}

module.exports = runSmsTests;

if (require.main === module) {
  runSmsTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
