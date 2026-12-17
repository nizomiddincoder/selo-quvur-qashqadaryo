// Telegram yuborish servisi (src/services/telegramSend.js) — sdelka kartochkasi
// chati va Telegram sahifasi uchun yagona yo'l. Tarmoqqa chiqmaydi: faqat kanal
// tanlash tartibi va yuborishdan OLDINGI rad etishlar tekshiriladi (rad etilgan
// xabar bazaga "yuborildi" bo'lib yozilmasligi kerak).
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const telegramSend = require('../src/services/telegramSend');

module.exports = async function runTelegramSendTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🧪 TELEGRAM YUBORISH SERVISI (sdelka chati)');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  const savedBot = process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const tenant = await prisma.tenant.create({ data: { name: 'TG test ' + stamp, slug: 'tg-test-' + stamp } });
  const other = await prisma.tenant.create({ data: { name: 'TG test2 ' + stamp, slug: 'tg-test2-' + stamp } });
  const tenantId = tenant.id;
  try {
    const linked = await prisma.client.create({ data: { tenantId, name: 'Bog\'langan', telegramId: '700' + Math.floor(Math.random() * 1e6) } });
    const unlinked = await prisma.client.create({ data: { tenantId, name: 'Bog\'lanmagan', phone: '+998901112233' } });
    const count = () => prisma.telegramMessage.count({ where: { tenantId } });
    const send = (client, extra) => telegramSend.sendToClient({ tenantId, client, text: 'Salom', ...(extra || {}) });

    await test('1. Kanal yo\'q — 400, bazaga "yuborildi" yozilmaydi', async () => {
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, linked), null);
      await assert.rejects(() => send(linked), (e) => e.status === 400 && /ulanmagan/.test(e.message));
      assert.strictEqual(await count(), 0);
    });

    await test('2. Telegram\'i bog\'lanmagan mijoz — 404', async () => {
      await assert.rejects(() => send(unlinked), (e) => e.status === 404);
    });

    await test('3. Boshqa kompaniya mijozi — 404 (tenant aralashmaydi)', async () => {
      await assert.rejects(() => telegramSend.sendToClient({ tenantId: other.id, client: linked, text: 'x' }), (e) => e.status === 404);
    });

    await test('4. Bo\'sh matn va xavfli ilova manzili rad etiladi', async () => {
      await assert.rejects(() => send(linked, { text: '   ' }), (e) => e.status === 400);
      await assert.rejects(() => send(linked, { text: '', attachmentUrl: 'javascript:alert(1)' }), (e) => e.status === 400);
    });

    await test('5. Kanal tartibi: Umnico > profil (MTProto) > Wazzup > bot', async () => {
      await prisma.companySettings.create({ data: { tenantId, wazzupApiKey: 'w-key' } });
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, linked), 'wazzup');
      await prisma.companySettings.update({ where: { tenantId }, data: { telegramSessionString: 'sess' } });
      // Mijoz profilga yozmagan (access hash yo'q) va Wazzup bor — Wazzup qoladi
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, linked), 'wazzup');
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, { ...linked, telegramAccessHash: '123' }), 'mtproto');
      await prisma.companySettings.update({ where: { tenantId }, data: { umnicoApiToken: 'u' } });
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, { ...linked, telegramAccessHash: '123', umnicoLeadId: 5 }), 'umnico');
      await prisma.companySettings.update({ where: { tenantId }, data: { wazzupApiKey: null, telegramSessionString: null, umnicoApiToken: null } });
      process.env.TELEGRAM_BOT_TOKEN = 'test';
      assert.strictEqual(await telegramSend.resolveChannel(tenantId, linked), 'bot');
      delete process.env.TELEGRAM_BOT_TOKEN;
    });
  } finally {
    if (savedBot !== undefined) process.env.TELEGRAM_BOT_TOKEN = savedBot; else delete process.env.TELEGRAM_BOT_TOKEN;
    for (const t of [tenantId, other.id]) {
      await prisma.telegramMessage.deleteMany({ where: { tenantId: t } }).catch(() => {});
      await prisma.companySettings.deleteMany({ where: { tenantId: t } }).catch(() => {});
      await prisma.client.deleteMany({ where: { tenantId: t } }).catch(() => {});
      await prisma.tenant.delete({ where: { id: t } }).catch(() => {});
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta Telegram yuborish testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
