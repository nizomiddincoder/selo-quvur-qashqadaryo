/**
 * LEAD DUBLIKATI testlari — bitta mijoz = bitta kartochka.
 *
 *  • telefon formatlari ("+998 90 ...", "90...", "998...") bitta odam;
 *  • takroriy lead yangi kartochka ochmaydi — birinchisiga yoziladi,
 *    hisoblagich oshadi, "Dublikat lead" yozuvi qo'shiladi;
 *  • provayderning texnik qayta yuborishi (shu manba+forma, 2 daqiqa ichida)
 *    hisoblagichni oshirmaydi; boshqa forma — oshiradi;
 *  • yangi forma javoblari faqat BO'SH maydonlarga yoziladi;
 *  • yopilgan oy (Tarix) kartochkasi hisobga olinmaydi — yangi kartochka;
 *  • boshqa kompaniyaning shu raqamli mijozi bilan aralashmaydi;
 *  • to'liq oqim (handleUniversalLead): ikki marta kelgan lead → 1 kartochka;
 *  • modul yo'q tarifda — eski xatti-harakat.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const dedupe = require('../src/services/leadDedupe');
const leadService = require('../src/services/leadService');

async function runLeadDedupeTests() {
  console.log('\n==================================================');
  console.log('🔁 RUNNING LEAD DEDUPE TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  await test('telefon: oxirgi 9 raqam — turli formatlar bitta odam', async () => {
    for (const p of ['+998 90 123-45-67', '901234567', '998901234567', '(90) 123 45 67']) {
      assert.strictEqual(dedupe.last9(p), '901234567', p);
    }
    assert.strictEqual(dedupe.last9('12345'), null, 'qisqa raqam bilan moslashtirilmaydi');
    assert.strictEqual(dedupe.last9(null), null);
    assert.strictEqual(dedupe.leadKey('Yuboraman', ' Selo CRM '), 'yuboraman|selo crm');
  });

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'LD test ' + stamp, slug: 'ld-test-' + stamp } });
  const t2 = await prisma.tenant.create({ data: { name: 'LD test2 ' + stamp, slug: 'ld-test2-' + stamp } });
  const tenantIds = [t1.id, t2.id];
  const ALL = prisma.ALL_PERIODS;
  // Har test o'z raqami bilan (boshqa testlar/bazadagi ma'lumot bilan to'qnashmasin)
  const uniq = String(stamp).slice(-7);
  const PHONE = '+99893' + uniq;

  try {
    if (!dedupe.enabled()) {
      await test('tarifda modul yo\'q — mergeIfDuplicate hech narsa qilmaydi', async () => {
        const c = await prisma.client.create({ data: { tenantId: t1.id, name: 'X', phone: PHONE } });
        await prisma.deal.create({ data: { tenantId: t1.id, productName: 'A', clientId: c.id } });
        assert.strictEqual(await dedupe.mergeIfDuplicate({ tenantId: t1.id, phones: [PHONE], source: 'yuboraman' }), null);
      });
    } else {
      const client = await prisma.client.create({ data: { tenantId: t1.id, name: 'Ali Valiyev', phone: PHONE } });
      const deal = await prisma.deal.create({ data: {
        tenantId: t1.id, productName: 'Selo CRM', clientId: client.id, customFields: JSON.stringify({ Biznes: 'Savdo' }),
        lastLeadKey: dedupe.leadKey('yuboraman', 'Selo CRM'), createdAt: new Date(Date.now() - 10 * 60 * 1000)
      } });
      const reload = () => prisma.deal.findUnique({ where: { id: deal.id } });

      await test('takroriy lead birinchi kartochkaga yoziladi (boshqa formatdagi raqam bilan)', async () => {
        const r = await dedupe.mergeIfDuplicate({
          tenantId: t1.id, phones: ['93 ' + uniq.slice(0, 3) + ' ' + uniq.slice(3)], source: 'yuboraman',
          name: 'Ali', product: 'Selo CRM', answers: { Biznes: 'Boshqa', Hudud: 'Toshkent' }
        });
        assert.ok(r, 'dublikat topilishi kerak');
        assert.strictEqual(r.deal.id, deal.id);
        assert.strictEqual(r.retry, false);
        const d = await reload();
        assert.strictEqual(d.duplicateCount, 1);
        assert.ok(d.lastDuplicateAt);
        const cf = JSON.parse(d.customFields);
        assert.strictEqual(cf.Biznes, 'Savdo', 'mavjud javob bosib yozilmasligi kerak');
        assert.strictEqual(cf.Hudud, 'Toshkent', 'yangi javob bo\'sh maydonga yozilishi kerak');
        const log = await prisma.activityLog.findFirst({ where: { dealId: deal.id, action: 'DUPLICATE_LEAD' } });
        assert.ok(log && /2-murojaat/.test(log.details) && /Hudud: Toshkent/.test(log.details));
        assert.strictEqual(await prisma.deal.count({ where: { tenantId: t1.id } }), 1, 'yangi kartochka ochilmasligi kerak');
      });

      await test('texnik qayta yuborish (shu manba+forma, darhol) hisoblagichni oshirmaydi', async () => {
        const r = await dedupe.mergeIfDuplicate({ tenantId: t1.id, phones: [PHONE], source: 'yuboraman', product: 'Selo CRM' });
        assert.strictEqual(r.retry, true);
        assert.strictEqual((await reload()).duplicateCount, 1);
        assert.strictEqual(await prisma.activityLog.count({ where: { dealId: deal.id, action: 'DUPLICATE_LEAD' } }), 1);
      });

      await test('boshqa forma/manba — haqiqiy takroriy murojaat, hisoblagich oshadi', async () => {
        const r = await dedupe.mergeIfDuplicate({ tenantId: t1.id, phones: [PHONE], source: 'meta', product: 'Instagram reklama' });
        assert.strictEqual(r.retry, false);
        assert.strictEqual((await reload()).duplicateCount, 2);
      });

      await test('boshqa kompaniyaning shu raqamli mijozi bilan aralashmaydi', async () => {
        assert.strictEqual(await dedupe.findExistingDeal(t2.id, [PHONE]), null);
      });

      await test('yopilgan oy (Tarix) kartochkasi hisobga olinmaydi', async () => {
        await prisma.deal.update({ where: { id: deal.id }, data: { closedPeriodId: 999999 } });
        assert.strictEqual(await dedupe.findExistingDeal(t1.id, [PHONE]), null);
        await prisma.deal.update({ where: { id: deal.id }, data: { closedPeriodId: null } });
      });

      await test('to\'liq oqim: bir xil telefonli 2 ta lead → 1 kartochka, ikkinchisi dublikat', async () => {
        const phone = '+99894' + uniq;
        const r1 = await leadService.handleUniversalLead('yuboraman', { name: 'Vali', phone, product_name: 'Selo Pro' }, null, t1.id);
        assert.ok(r1.deal && !r1.duplicate);
        const r2 = await leadService.handleUniversalLead('yuboraman', { name: 'Vali', phone: phone.replace('+998', ''), product_name: 'Selo Basic' }, null, t1.id);
        assert.strictEqual(r2.duplicate, true);
        assert.strictEqual(r2.deal.id, r1.deal.id);
        assert.strictEqual(r2.client.id, r1.client.id);
        const deals = await prisma.deal.findMany({ where: { tenantId: t1.id, clientId: r1.client.id } });
        assert.strictEqual(deals.length, 1, 'faqat bitta kartochka');
        assert.strictEqual(deals[0].duplicateCount, 1);
        const r3 = await leadService.handleUniversalLead('yuboraman', { name: 'Vali', phone, product_name: 'Selo Basic' }, null, t1.id);
        assert.strictEqual(r3.retry, true, 'darhol takrorlangan bir xil so\'rov — texnik qayta yuborish');
        assert.strictEqual((await prisma.deal.findUnique({ where: { id: r1.deal.id } })).duplicateCount, 1);
      });

      await test('telefonsiz lead dublikat sifatida birlashtirilmaydi', async () => {
        assert.strictEqual(await dedupe.mergeIfDuplicate({ tenantId: t1.id, phones: [null, ''], source: 'x' }), null);
      });
    }
  } finally {
    const w = { tenantId: { in: tenantIds } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.contact.deleteMany({ where: w }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta dublikat testi yiqildi`);
}

if (require.main === module) {
  runLeadDedupeTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runLeadDedupeTests;
