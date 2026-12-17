/**
 * KUNLIK HISOBOT → TELEGRAM testlari (Telegram API soxta — tarmoqqa chiqilmaydi).
 *
 *  • token: format tekshiruvi, getMe orqali tasdiqlash, shifrlab saqlanadi,
 *    brauzerga qiymati qaytmaydi;
 *  • chatni aniqlash (getUpdates) — botga yozgan / bot qo'shilgan chatlar;
 *  • xabar: lidlar, ishlangan, zakaz/otkaz, har bir operator — keldi-ketdi,
 *    online, nechta mijoz; kirmagan operator; HTML xavfsiz;
 *  • avtomatik: belgilangan soatdan keyin bir marta; vaqti kelmasa — yo'q;
 *    o'chirilgan bo'lsa — yo'q;
 *  • operator kartasi: lid bilan ishlamagan, lekin bugun kelgan operator ham.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const tgSvc = require('../src/services/dailyReportTelegram');
const report = require('../src/services/dailyReport');
const { getTodayStr } = require('../src/services/activityService');

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmn';

async function runDailyReportTelegramTests() {
  console.log('\n==================================================');
  console.log('📨 RUNNING DAILY REPORT → TELEGRAM TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Soxta Telegram API ──
  const realFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, opts) => {
    const m = /api\.telegram\.org\/bot([^/]+)\/(\w+)/.exec(String(url));
    if (!m) return realFetch(url, opts);
    const [, token, method] = m;
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    calls.push({ token, method, body });
    const json = (status, data) => ({ status, json: async () => data });
    if (token !== TOKEN) return json(401, { ok: false, description: 'Unauthorized' });
    if (method === 'getMe') return json(200, { ok: true, result: { id: 1, username: 'selo_hisobot_bot' } });
    if (method === 'getUpdates') return json(200, { ok: true, result: [
      { message: { chat: { id: 555111, type: 'private', first_name: 'Mirabbos' } } },
      { my_chat_member: { chat: { id: -100777, type: 'supergroup', title: 'Selo rahbarlar' } } },
      { message: { chat: { id: 555111, type: 'private', first_name: 'Mirabbos' } } }
    ] });
    if (method === 'sendMessage') return json(200, { ok: true, result: { message_id: 9 } });
    return json(400, { ok: false, description: 'unknown' });
  };

  const stamp = Date.now();
  // Trunk: tarif TENANT darajasida — kunlik hisobot 'selo' tarifida (runScheduled
  // modul yo'q tarifdagi korxonaga yubormaydi)
  const t1 = await prisma.tenant.create({ data: { name: 'TG test ' + stamp, slug: 'tg-test-' + stamp, plan: 'selo' } });
  const today = getTodayStr();

  try {
    const mk = (n, role) => prisma.user.create({ data: { tenantId: t1.id, role, email: `tg-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk('Mirabbos', 'admin');
    const qod = await mk('Qodirxon <b>', 'operator');
    const abd = await mk('Abdumalik', 'operator');
    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const N = await prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name: 'Yangi', order: 1 } });
    const Q = await prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name: 'Qayta aloqa', order: 2 } });
    const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Mijoz', phone: '+998900000055' } });
    const d1 = await prisma.deal.create({ data: { tenantId: t1.id, pipelineId: pl.id, stageId: Q.id, clientId: client.id, productName: 'x', managerId: qod.id, createdAt: new Date(Date.now() - 2 * 86400e3) } });
    await prisma.dealStageHistory.create({ data: { tenantId: t1.id, dealId: d1.id, fromStageId: N.id, toStageId: Q.id, changedById: qod.id, changedAt: new Date(Date.now() - 60e3) } });
    // Qodirxon bugun 09:00 atrofida keldi va hozir onlayn; Abdumalik keldi, lekin lid bilan ishlamadi
    await prisma.userSessionLog.create({ data: { tenantId: t1.id, userId: qod.id, date: today, firstLogin: new Date(Date.now() - 5 * 3600e3), lastPing: new Date(Date.now() - 20e3), activeSeconds: 4 * 3600, idleSeconds: 900 } });
    await prisma.userSessionLog.create({ data: { tenantId: t1.id, userId: abd.id, date: today, firstLogin: new Date(Date.now() - 3 * 3600e3), lastPing: new Date(Date.now() - 2 * 3600e3), activeSeconds: 1800, idleSeconds: 0 } });

    await test('operator kartasi: keldi, oxirgi signal, online; kelib lid bilan ishlamagan ham ko\'rinadi', async () => {
      const r = await report.build(t1.id, {});
      const O = Object.fromEntries(r.operators.map(o => [o.name, o]));
      assert.strictEqual(O['Qodirxon <b>'].workedLeads, 1);
      assert.strictEqual(O['Qodirxon <b>'].presence.online, true);
      assert.strictEqual(O['Qodirxon <b>'].presence.onlineSec, 4 * 3600 + 900);
      assert.ok(O.Abdumalik, 'kelgan, lekin lid bilan ishlamagan operator');
      assert.strictEqual(O.Abdumalik.workedLeads, 0);
      assert.strictEqual(O.Abdumalik.presence.online, false);
    });

    await test('token: noto\'g\'ri format va noto\'g\'ri token rad etiladi', async () => {
      await assert.rejects(() => tgSvc.saveSettings(t1.id, { token: 'salom' }), /formati/);
      await assert.rejects(() => tgSvc.saveSettings(t1.id, { token: '987654321:BBwrongTokenForTests_abcdefghijklmnopq' }), /noto'g'ri yoki bekor/);
      assert.strictEqual((await tgSvc.getStatus(t1.id)).tokenSaved, false);
    });

    await test('token saqlanadi: shifrlangan, brauzerga faqat oxirgi 4 belgi', async () => {
      const st = await tgSvc.saveSettings(t1.id, { token: TOKEN });
      assert.strictEqual(st.tokenSaved, true);
      assert.strictEqual(st.botName, '@selo_hisobot_bot');
      assert.strictEqual(st.tokenHint, '••••' + TOKEN.slice(-4));
      assert.ok(!JSON.stringify(st).includes(TOKEN));
      const row = await prisma.companySettings.findFirst({ where: { tenantId: t1.id } });
      assert.ok(row.dailyReportBotToken && !row.dailyReportBotToken.includes(TOKEN), 'bazada ochiq holda emas');
    });

    await test('chatni aniqlash: botga yozganlar va bot qo\'shilgan guruh (takrorsiz)', async () => {
      const chats = await tgSvc.findChats(t1.id);
      assert.deepStrictEqual(chats.map(c => [c.id, c.title]), [['555111', 'Mirabbos'], ['-100777', 'Selo rahbarlar']]);
    });

    await test('chatsiz yuborib bo\'lmaydi; avtomatikni chatsiz yoqib bo\'lmaydi', async () => {
      await assert.rejects(() => tgSvc.send(t1.id), /chatni tanlang/);
      await assert.rejects(() => tgSvc.saveSettings(t1.id, { enabled: true }), /bot va chatni/);
      await assert.rejects(() => tgSvc.saveSettings(t1.id, { time: '25:00' }), /Vaqt/);
    });

    await test('yuborish: xabar qisqa va aniq, HTML xavfsiz', async () => {
      await tgSvc.saveSettings(t1.id, { chatId: '-100777', chatTitle: 'Selo rahbarlar', time: '19:00' });
      calls.length = 0;
      const r = await tgSvc.send(t1.id);
      assert.strictEqual(r.ok, true);
      const msg = calls.find(c => c.method === 'sendMessage');
      assert.strictEqual(msg.body.chat_id, '-100777');
      assert.strictEqual(msg.body.parse_mode, 'HTML');
      const text = msg.body.text;
      assert.ok(/KUNLIK HISOBOT/.test(text));
      assert.ok(/Yangi lidlar: <b>\d+<\/b>/.test(text));
      assert.ok(/Ishlangan mijozlar: <b>1<\/b>/.test(text));
      assert.ok(/<b>1\. Qodirxon &lt;b&gt;<\/b>  🟢 onlayn\n   🤝 <b>1 mijoz<\/b> bilan ishladi\n   🕘 Keldi \d\d:\d\d · hozir ishda\n   ⏱ Onlayn 4 soat 15 daq · tanaffus 15 daq\n   📋 1 bosqich/.test(text), text);
      assert.ok(/<b>2\. Abdumalik<\/b>  ⚫ chiqib ketgan\n   ⚠️ <b>Lid bilan ishlamadi<\/b>/.test(text), 'kelgan, lekin ishlamagan');
      assert.ok(/🏆 Eng faol: <b>Qodirxon &lt;b&gt;<\/b> — 1 mijoz/.test(text));
      assert.ok(/⚠️ E'tibor: Abdumalik — lid bilan ishlamadi/.test(text));
      assert.ok(!text.includes('<b>Qodirxon <b>'), 'ism HTML sifatida talqin qilinmaydi');
      assert.ok(text.length < 4096);
    });

    await test('administrator ko\'rinadi, lekin asosiy emas: oxirida, "Eng faol" emas', async () => {
      const op = (name, role, workedLeads, extra = {}) => ({ id: name.length, name, role, workedLeads, actions: workedLeads * 2, stageChanges: workedLeads, comments: 0, calls: 0, callsAnswered: 0, tasks: 0, won: 0, lost: 0, presence: null, ...extra });
      const text = tgSvc.formatMessage({
        date: '2026-11-20', isToday: false, until: new Date(),
        totals: { newLeads: 3, workedLeads: 15, won: 1, lost: 2 }, stages: [],
        operators: [op('Boshliq', 'admin', 9), op('Qodirxon', 'operator', 6), op('Ali', 'operator', 0, { actions: 0 })]
      });
      const iOp = text.indexOf('Operatorlar'), iQ = text.indexOf('Qodirxon'), iAdm = text.indexOf('Administrator'), iB = text.indexOf('Boshliq');
      assert.ok(iOp < iQ && iQ < iAdm && iAdm < iB, text);
      assert.ok(/<b>1\. Qodirxon<\/b>/.test(text), 'operatorlar raqami adminsiz');
      assert.ok(/Boshliq — 9 mijoz · 9 bosqich/.test(text));
      assert.ok(/🏆 Eng faol: <b>Qodirxon<\/b> — 6 mijoz/.test(text), 'admin eng faol deb ko\'rsatilmaydi');
      assert.ok(/⚪ <b>Ali<\/b> — bugun kirmagan/.test(text));
      assert.ok(/kechqurun/.test(text));
    });

    await test('avtomatik: vaqti kelmasa — yo\'q; kelganda — bir marta; o\'chirilsa — yo\'q', async () => {
      await tgSvc.saveSettings(t1.id, { enabled: true, time: '19:00' });
      const at = (h, m) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h - 5, m)); };
      calls.length = 0;
      assert.deepStrictEqual((await tgSvc.runScheduled({ now: at(18, 55) })).filter(id => id === t1.id), []);
      assert.deepStrictEqual((await tgSvc.runScheduled({ now: at(19, 2) })).filter(id => id === t1.id), [t1.id]);
      assert.deepStrictEqual((await tgSvc.runScheduled({ now: at(19, 7) })).filter(id => id === t1.id), [], 'bir kunda bir marta');
      assert.strictEqual(calls.filter(c => c.method === 'sendMessage').length, 1);
      const st = await tgSvc.getStatus(t1.id);
      assert.ok(st.lastSentDate);
      await tgSvc.saveSettings(t1.id, { enabled: false });
      const row = await prisma.companySettings.findFirst({ where: { tenantId: t1.id } });
      const cfg = JSON.parse(row.dailyReportTelegram); cfg.lastSentDate = null;
      await prisma.companySettings.update({ where: { id: row.id }, data: { dailyReportTelegram: JSON.stringify(cfg) } });
      assert.deepStrictEqual((await tgSvc.runScheduled({ now: at(20, 0) })).filter(id => id === t1.id), [], 'o\'chirilgan');
    });
  } finally {
    global.fetch = realFetch;
    const w = { tenantId: t1.id };
    const users = (await prisma.user.findMany({ where: w, select: { id: true } })).map(u => u.id);
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...prisma.ALL_PERIODS } }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.delete({ where: { id: t1.id } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta Telegram hisobot testi yiqildi`);
}

if (require.main === module) {
  runDailyReportTelegramTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runDailyReportTelegramTests;
