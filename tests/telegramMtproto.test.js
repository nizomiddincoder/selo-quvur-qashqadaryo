/**
 * TELEGRAM SHAXSIY PROFIL (MTProto) — xavfsizlik va chat testlari.
 *
 * Telegram tarmog'iga ulanilmaydi: kiruvchi xabar ishlovchisi soxta
 * hodisalar bilan, API esa haqiqiy server bilan (faqat tekshiruv va
 * kirish nazorati) sinovdan o'tkaziladi.
 *
 *  • sessiya bazada shifrlangan, buzilgan/boshqa kalit bilan ochilmaydi;
 *  • Telegram xizmat xabarlari (777000 — LOGIN KODLARI), botlar, guruhlar
 *    CRM'ga yozilmaydi;
 *  • bir xabar ikki marta kelsa bitta yozuv; kompaniyalar aralashmaydi;
 *  • login API: faqat admin, kirish ma'lumotlari tekshiriladi, login
 *    boshlanmagan bo'lsa kod/parol qabul qilinmaydi;
 *  • tarifda Telegram yo'q bo'lsa hamma marshrut 404.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const { hasModule } = require('../src/config/edition');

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
  try { json = await res.json(); } catch (_) { /* JSON emas */ }
  return { status: res.status, json };
}

// Soxta gramjs NewMessage hodisasi
function fakeEvent({ userId, id, text = '', out = false, isPrivate = true, chat = {}, photo }) {
  return {
    isPrivate,
    message: {
      id, out, message: text, date: Math.floor(Date.now() / 1000), photo,
      peerId: { userId },
      getChat: async () => ({ id: userId, firstName: 'Ali', lastName: 'Valiyev', username: 'ali_v', accessHash: '123456789', ...chat })
    }
  };
}

async function runTelegramMtprotoTests() {
  console.log('\n==================================================');
  console.log('✈️  RUNNING TELEGRAM MTPROTO TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Shifrlash ──
  const box = require('../src/utils/secretBox');
  await test('secretBox: shifrlanadi va ochiladi, ochiq matn ko\'rinmaydi', async () => {
    const s = box.seal('1BVtsOK-session-string');
    assert.ok(box.isSealed(s));
    assert.ok(!s.includes('session-string'));
    assert.strictEqual(box.open(s), '1BVtsOK-session-string');
    assert.notStrictEqual(box.seal('x'), box.seal('x'), 'IV takrorlanmasligi kerak');
  });
  await test('secretBox: buzilgan yoki boshqa kalit bilan → null', async () => {
    const s = box.seal('maxfiy');
    const raw = Buffer.from(s.slice(7), 'base64'); raw[raw.length - 1] ^= 1;
    assert.strictEqual(box.open('enc:v1:' + raw.toString('base64')), null);
    const old = process.env.DATA_ENCRYPTION_KEY;
    process.env.DATA_ENCRYPTION_KEY = 'boshqa-kalit-boshqa-kalit-boshqa-kalit';
    try { assert.strictEqual(box.open(s), null); } finally {
      if (old === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = old;
    }
    assert.strictEqual(box.open('eski-ochiq-qiymat'), 'eski-ochiq-qiymat', 'eski yozuvlar o\'qilishi kerak');
  });
  await test('secretBox v2: shifr kompaniya/maydon kontekstiga bog\'langan', async () => {
    const tg = require('../src/services/telegramMtproto');
    const ctxA = tg.sealContext(1, 'session');
    const s = box.seal('sessiya-A', ctxA);
    assert.ok(s.startsWith('enc:v2:'));
    assert.strictEqual(box.open(s, ctxA), 'sessiya-A');
    assert.strictEqual(box.open(s, tg.sealContext(2, 'session')), null, 'boshqa kompaniya qatoriga ko\'chirilsa ochilmasin');
    assert.strictEqual(box.open(s, tg.sealContext(1, 'apiHash')), null, 'boshqa maydonga ko\'chirilsa ochilmasin');
    assert.strictEqual(box.open(s), null, 'v2 kontekstsiz ochilmasin');
    const v1 = box.seal('eski');
    assert.strictEqual(box.open(v1, ctxA), 'eski', 'v1 yozuvlar o\'qilishi (keyin v2 ga o\'tkazilishi) kerak');
    assert.ok(!box.isSealed(v1, ctxA) && box.isSealed(s, ctxA));
  });

  // ── Kod qayerga ketgani ──
  const describe = require('../src/routes/telegram').__describeSentCode;
  const sent = (cls, extra = {}, next) => ({ phoneCodeHash: 'h', type: { className: cls, ...extra }, nextType: next ? { className: next } : undefined, timeout: 60 });
  await test('kod ilovaga ketsa "SMS yuborildi" deyilmaydi, ilovadagi "Telegram" chati ko\'rsatiladi', async () => {
    const i = describe(sent('auth.SentCodeTypeApp', {}, 'auth.CodeTypeSms'), '+998901234567');
    assert.strictEqual(i.via, 'app');
    assert.ok(/Telegram/.test(i.message) && /EMAS/.test(i.message), i.message);
    assert.strictEqual(i.canResend, true);
    assert.strictEqual(i.next, 'sms');
    assert.strictEqual(i.resendAfter, 60);
  });
  await test('email talab qilinsa / Firebase — jarayon davom etmaydi, aniq yo\'riqnoma', async () => {
    const e = describe(sent('auth.SentCodeTypeSetUpEmailRequired'), '+998901234567');
    assert.strictEqual(e.usable, false);
    assert.ok(/Login email/.test(e.message));
    assert.strictEqual(describe(sent('auth.SentCodeTypeFirebaseSms'), '+1').usable, false);
    const m = describe(sent('auth.SentCodeTypeEmailCode', { emailPattern: 'a***@gmail.com' }), '+1');
    assert.ok(m.message.includes('a***@gmail.com'));
    assert.strictEqual(describe(sent('auth.SentCodeTypeSms'), '+1').via, 'sms');
  });

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'TG test ' + stamp, slug: 'tg-test-' + stamp } });
  const t2 = await prisma.tenant.create({ data: { name: 'TG test2 ' + stamp, slug: 'tg-test2-' + stamp } });
  const tenantIds = [t1.id, t2.id];
  const tg = require('../src/services/telegramMtproto');
  const events = [];
  tg.setBroadcast((e) => events.push(e));
  const USER = String(700000000 + (stamp % 100000));

  let server;
  try {
    // ── Kiruvchi xabarlar ──
    await test('777000 (Telegram login kodlari) CRM\'ga HECH QACHON yozilmaydi', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: '777000', id: 1, text: 'Login code: 12345', chat: { firstName: 'Telegram' } }));
      assert.strictEqual(await prisma.telegramMessage.count({ where: { tenantId: t1.id } }), 0);
      assert.strictEqual(await prisma.client.count({ where: { tenantId: t1.id } }), 0);
    });
    await test('bot, guruh va "Saqlangan xabarlar" e\'tiborsiz qoldiriladi', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: '5550001', id: 1, text: 'spam', chat: { bot: true } }));
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: '5550002', id: 1, text: 'guruh', isPrivate: false }));
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: '5550003', id: 1, text: 'eslatma', chat: { self: true } }));
      assert.strictEqual(await prisma.telegramMessage.count({ where: { tenantId: t1.id } }), 0);
    });
    await test('kiruvchi xabar: mijoz yaratiladi, access hash saqlanadi, o\'qilmagan +1', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: USER, id: 10, text: 'Salom, narxi qancha?' }));
      const c = await prisma.client.findFirst({ where: { tenantId: t1.id, telegramId: USER } });
      assert.ok(c, 'mijoz yaratilmadi');
      assert.strictEqual(c.name, 'Ali Valiyev');
      assert.strictEqual(c.telegramAccessHash, '123456789');
      assert.strictEqual(c.telegramUnreadCount, 1);
      const m = await prisma.telegramMessage.findFirst({ where: { tenantId: t1.id, clientId: c.id } });
      assert.strictEqual(m.text, 'Salom, narxi qancha?');
      assert.strictEqual(m.isOutgoing, false);
      assert.ok(events.some(e => e.type === 'telegram_message' && e.tenantId === t1.id), 'WebSocket hodisasi yo\'q');
    });
    await test('bir xabar ikki marta kelsa — bitta yozuv', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: USER, id: 10, text: 'Salom, narxi qancha?' }));
      assert.strictEqual(await prisma.telegramMessage.count({ where: { tenantId: t1.id } }), 1);
    });
    await test('rasm: matn o\'rniga [Rasm], turi image', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: USER, id: 11, photo: {} }));
      const m = await prisma.telegramMessage.findFirst({ where: { tenantId: t1.id, messageId: `mtp_${USER}_11` } });
      assert.strictEqual(m.text, '[Rasm]');
      assert.strictEqual(m.attachmentType, 'image');
    });
    await test('telefondan begonaga yozilgan xabar mijoz yaratmaydi', async () => {
      await tg.__handleNewMessage(t1.id, fakeEvent({ userId: '5559999', id: 3, text: 'shaxsiy', out: true }));
      assert.strictEqual(await prisma.client.count({ where: { tenantId: t1.id, telegramId: '5559999' } }), 0);
    });
    await test('ikki kompaniya: bir odam ikkalasiga yozsa yozuvlar aralashmaydi', async () => {
      await tg.__handleNewMessage(t2.id, fakeEvent({ userId: USER, id: 10, text: 'Ikkinchi kompaniyaga' }));
      const c1 = await prisma.client.findFirst({ where: { tenantId: t1.id, telegramId: USER } });
      const c2 = await prisma.client.findFirst({ where: { tenantId: t2.id, telegramId: USER } });
      assert.ok(c1 && c2 && c1.id !== c2.id);
      assert.strictEqual(await prisma.telegramMessage.count({ where: { tenantId: t2.id } }), 1);
      assert.strictEqual(await prisma.telegramMessage.count({ where: { tenantId: t1.id, text: 'Ikkinchi kompaniyaga' } }), 0);
    });

    // ── API ──
    const mk = (n, role, access) => prisma.user.create({ data: {
      tenantId: t1.id, role, email: `tg-${n}-${stamp}@test.local`, fullName: `TG ${n}`,
      password: 'x', isActive: true, allowedSections: access || null
    } });
    const admin = await mk('admin', 'admin');
    const op = await mk('op', 'operator', JSON.stringify({ sections: ['telegram'], actions: [] }));
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const tAdmin = sign(admin), tOp = sign(op);
    const enabled = hasModule('telegram');
    const want = (code) => (enabled ? code : 404);

    server = await startServer();

    await test('send-code: operator → 403 (faqat admin profil ulaydi)', async () => {
      const r = await api(tOp, 'POST', '/api/telegram/send-code', { phone: '+998901234567', apiId: '123', apiHash: 'a'.repeat(32) });
      assert.strictEqual(r.status, want(403));
    });
    await test('send-code: noto\'g\'ri telefon / API ID / API Hash → 400 (Telegram\'ga so\'rov ketmaydi)', async () => {
      for (const body of [
        { phone: 'abc', apiId: '123', apiHash: 'a'.repeat(32) },
        { phone: '+998901234567', apiId: '12x', apiHash: 'a'.repeat(32) },
        { phone: '+998901234567', apiId: '123', apiHash: 'not-a-hash' },
        { phone: { $ne: 1 }, apiId: '123', apiHash: 'a'.repeat(32) }
      ]) {
        const r = await api(tAdmin, 'POST', '/api/telegram/send-code', body);
        assert.strictEqual(r.status, want(400), JSON.stringify(body) + ' → ' + r.status);
      }
    });
    await test('verify-code / verify-password: login boshlanmagan bo\'lsa → 400', async () => {
      const a = await api(tAdmin, 'POST', '/api/telegram/verify-code', { phone: '+998901234567', code: '12345' });
      const c = await api(tAdmin, 'POST', '/api/telegram/resend-code', { loginId: 'x' });
      assert.strictEqual(c.status, want(400), 'resend-code ' + c.status);
      const b = await api(tAdmin, 'POST', '/api/telegram/verify-password', { phone: '+998901234567', password: 'x' });
      assert.strictEqual(a.status, want(400));
      assert.strictEqual(b.status, want(400));
    });
    await test('status: sessiya bo\'lmasa "ulanmagan"; operatorga telefon yashiriladi', async () => {
      await prisma.companySettings.create({ data: { tenantId: t1.id, telegramPhone: '+998901234567' } });
      const r = await api(tAdmin, 'GET', '/api/telegram/status');
      if (!enabled) return assert.strictEqual(r.status, 404);
      assert.strictEqual(r.json.connected, false, 'faqat telefon bilan "ulangan" deyilmasligi kerak');
      await prisma.companySettings.updateMany({ where: { tenantId: t1.id }, data: { telegramSessionString: box.seal('fake') } });
      const ro = await api(tOp, 'GET', '/api/telegram/status');
      assert.strictEqual(ro.json.connected, true);
      assert.ok(!String(ro.json.phone).includes('901234'), 'operatorga to\'liq raqam ko\'rindi');
    });
    await test('status/settings javobida sessiya satri hech qachon qaytmaydi', async () => {
      const r = await api(tAdmin, 'GET', '/api/settings');
      assert.ok(!JSON.stringify(r.json || {}).includes('enc:v1:'), 'shifrlangan sessiya ham chiqmasligi kerak');
    });
  } finally {
    if (server) server.kill();
    await prisma.telegramMessage.deleteMany({ where: { tenantId: { in: tenantIds } } }).catch(() => {});
    await prisma.client.deleteMany({ where: { tenantId: { in: tenantIds } } }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: { tenantId: { in: tenantIds } } }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId: { in: tenantIds } } }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta Telegram testi yiqildi`);
}

if (require.main === module) {
  runTelegramMtprotoTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runTelegramMtprotoTests;
