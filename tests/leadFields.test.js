/**
 * LEAD-FORMA SAVOLLARI → SDELKA MAYDONLARI (src/services/leadFields.js):
 *  • birinchi lead: ism/telefon mijozga, savollar uchun maydon O'ZI yaratiladi,
 *    hudud — mijoz shahriga; javoblar sdelkada c_xxxx kalitlari bilan;
 *  • qayta lead (boshqacha yozilgan savol) — yangi maydon ochilmaydi;
 *  • forma o'zgardi — faqat yangi savolga maydon qo'shiladi;
 *  • Target (Meta) yo'li ham xuddi shunday (Graph API soxtalashtirilgan);
 *  • admin biriktirishni o'zgartiradi (eski oynadan saqlash lead-maydonlarni o'chirmaydi),
 *    "Yozilmasin", avtomatik rejim o'chiq, raqam turi;
 *  • parallel leadlar bitta savolga bitta maydon; test lead hech narsa yaratmaydi;
 *  • boshqa kompaniya sozlamasiga tegilmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const leadService = require('../src/services/leadService');
const leadFields = require('../src/services/leadFields');
const dealFields = require('../src/config/dealFields');

const PORT = 3116;
const BASE = `http://127.0.0.1:${PORT}`;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test' },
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

module.exports = async function runLeadFieldsTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🎯 LEAD SAVOLLARI → SDELKA MAYDONLARI');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const uniq = String(Date.now()).slice(-5);
  let phoneN = 0;
  const phone = () => '+99890' + uniq + String(++phoneN).padStart(2, '0');
  const mkTenant = async (n) => {
    const t = await prisma.tenant.create({ data: { name: 'LeadF ' + n + stamp, slug: 'leadf-' + n + stamp, plan: 'premium' } });
    const p = await prisma.pipeline.create({ data: { tenantId: t.id, name: 'Sotuv', isDefault: true } });
    await prisma.pipelineStage.create({ data: { tenantId: t.id, pipelineId: p.id, name: 'Yangi', order: 0 } });
    return t;
  };
  const tA = await mkTenant('a');
  const tB = await mkTenant('b');
  const cfgOf = async (tenantId) => dealFields.oqi((await prisma.companySettings.findFirst({ where: { tenantId } }) || {}).dealFormConfig);
  const lead = (tenantId, body) => leadService.handleUniversalLead('make', body, null, tenantId);
  const cfOf = async (dealId) => JSON.parse((await prisma.deal.findUnique({ where: { id: dealId } })).customFields || '{}');
  const keyOf = (cfg, label) => (cfg.custom.find(m => m.label === label) || {}).key;

  let server;
  const realFetch = global.fetch;
  try {
    await test('1. Birinchi lead: ism/telefon mijozga, savollarga maydon o\'zi yaratiladi, hudud — shaharga', async () => {
      const r = await lead(tA.id, { name: 'Ali Valiyev', phone: phone(), 'Biznesingiz qanday sohada?': 'Qurilish', 'Xodimlar soni': '15', 'Qaysi viloyatdasiz': 'Samarqand' });
      const deal = await prisma.deal.findUnique({ where: { id: r.deal.id }, include: { client: true } });
      assert.strictEqual(deal.client.name, 'Ali Valiyev');
      assert.ok(deal.client.phone && deal.client.phone.includes(uniq), 'telefon mijozda');
      assert.strictEqual(deal.client.city, 'Samarqand');
      const cfg = await cfgOf(tA.id);
      const kSoha = keyOf(cfg, 'Biznesingiz qanday sohada');
      const kXod = keyOf(cfg, 'Xodimlar soni');
      assert.ok(kSoha && kXod, 'ikkita maydon yaratilgan: ' + cfg.custom.map(m => m.label).join(', '));
      assert.ok(cfg.custom.every(m => m.from === 'lead'));
      assert.ok(cfg.layout.fields.client.includes(kSoha), 'Mijoz ma\'lumotlari bo\'limida');
      assert.strictEqual(cfg.leads.map[dealFields.savolKaliti('Qaysi viloyatdasiz')].t, 'city');
      const cf = JSON.parse(deal.customFields);
      assert.strictEqual(cf[kSoha], 'Qurilish');
      assert.strictEqual(cf[kXod], '15');
      assert.ok(!Object.keys(cf).some(k => !k.startsWith('c_')), 'savol nomli kalit qolmadi: ' + Object.keys(cf));
    });

    await test('2. Qayta lead, savol boshqacha yozilgan — yangi maydon ochilmaydi', async () => {
      const before = (await cfgOf(tA.id)).custom.length;
      const r = await lead(tA.id, { name: 'Vali G\'aniyev', phone: phone(), biznesingiz_qanday_sohada: 'Savdo', 'xodimlar_soni': '4' });
      const cfg = await cfgOf(tA.id);
      assert.strictEqual(cfg.custom.length, before);
      const cf = await cfOf(r.deal.id);
      assert.strictEqual(cf[keyOf(cfg, 'Biznesingiz qanday sohada')], 'Savdo');
      assert.strictEqual(cf[keyOf(cfg, 'Xodimlar soni')], '4');
    });

    await test('3. Forma o\'zgardi (3 haftadan keyin) — faqat yangi savolga maydon qo\'shiladi', async () => {
      const r = await lead(tA.id, { name: 'Sardor', phone: phone(), 'Biznesingiz qanday sohada?': 'IT', 'Oylik reklama byudjetingiz?': '5 mln' });
      const cfg = await cfgOf(tA.id);
      assert.strictEqual(cfg.custom.length, 3);
      const kByu = keyOf(cfg, 'Oylik reklama byudjetingiz');
      assert.ok(kByu);
      const cf = await cfOf(r.deal.id);
      assert.strictEqual(cf[kByu], '5 mln');
      assert.strictEqual(cf[keyOf(cfg, 'Biznesingiz qanday sohada')], 'IT');
    });

    await test('4. Target (Meta) yo\'li: forma javoblari ham maydonlarga tushadi', async () => {
      await prisma.companySettings.update({ where: { tenantId: tA.id }, data: { instagramAccessToken: 'EAA' + 'x'.repeat(60) } });
      const metaPhone = phone();
      global.fetch = async (url, opts) => {
        if (String(url).includes('graph.facebook.com')) {
          return new Response(JSON.stringify({ field_data: [
            { name: 'full_name', values: ['Malika Rasulova'] },
            { name: 'phone_number', values: [metaPhone] },
            { name: 'biznesingiz_qanday_sohada?', values: ['Go\'zallik saloni'] },
            { name: 'qaysi_tumandan?', values: ['Yunusobod'] },
            { name: 'sizga_qachon_qongiroq_qilaylik?', values: ['Kechqurun'] }
          ] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return realFetch(url, opts);
      };
      const leadgen = 'lg' + stamp.replace(/\D/g, '');
      await leadService.handleMetaWebhook({ object: 'page', entry: [{ id: 'p1', changes: [{ field: 'leadgen', value: { leadgen_id: leadgen, form_id: 'f1', ad_id: 'a1' } }] }] }, null, tA.id);
      global.fetch = realFetch;
      const deal = await prisma.deal.findFirst({ where: { tenantId: tA.id, externalLeadId: 'meta:' + leadgen }, include: { client: true } });
      assert.ok(deal, 'sdelka yaratilgan');
      assert.strictEqual(deal.source, 'target');
      assert.strictEqual(deal.client.name, 'Malika Rasulova');
      assert.strictEqual(deal.client.city, 'Yunusobod');
      const cfg = await cfgOf(tA.id);
      const cf = JSON.parse(deal.customFields);
      assert.strictEqual(cf[keyOf(cfg, 'Biznesingiz qanday sohada')], 'Go\'zallik saloni', 'eski savolning maydoni');
      const kQachon = keyOf(cfg, 'Sizga qachon qongiroq qilaylik');
      assert.ok(kQachon, 'yangi savolga maydon: ' + cfg.custom.map(m => m.label).join(', '));
      assert.strictEqual(cf[kQachon], 'Kechqurun');
    });

    server = await startServer();
    const admin = await prisma.user.create({ data: { tenantId: tA.id, role: 'admin', email: `leadf-admin-${stamp}@test.local`, fullName: 'Admin', password: 'x', isActive: true } });
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const patch = (body) => fetch(BASE + '/api/settings/deal-form', {
      method: 'PATCH', headers: { Authorization: `Bearer ${sign(admin)}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });

    await test('5. Eski oynadan saqlash lead-maydonlar va savollar ro\'yxatini o\'chirmaydi', async () => {
      const before = await cfgOf(tA.id);
      const r = await patch({ fields: before.fields, labels: {}, custom: [], layout: dealFields.tartibStandart([]) });
      assert.strictEqual(r.status, 200);
      const after = await cfgOf(tA.id);
      assert.deepStrictEqual(after.custom.map(m => m.key).sort(), before.custom.map(m => m.key).sort());
      assert.deepStrictEqual(Object.keys(after.leads.map).sort(), Object.keys(before.leads.map).sort());
      assert.ok(after.layout.fields.client.includes(before.custom[0].key), 'bo\'limi saqlangan');
    });

    await test('6. Admin yangi savolni eski maydonga biriktiradi va keraksiz maydonni o\'chiradi', async () => {
      const cfg = await cfgOf(tA.id);
      const kSoha = keyOf(cfg, 'Biznesingiz qanday sohada');
      const kByu = keyOf(cfg, 'Oylik reklama byudjetingiz');
      const map = JSON.parse(JSON.stringify(cfg.leads.map));
      map[dealFields.savolKaliti('Oylik reklama byudjetingiz?')].t = 'notes';
      map[dealFields.savolKaliti('Faoliyat turingiz?')] = { q: 'Faoliyat turingiz?', t: kSoha };
      map[dealFields.savolKaliti('Xodimlar soni')].t = '-';
      const r = await patch({ fields: cfg.fields, labels: {}, custom: cfg.custom.filter(m => m.key !== kByu), layout: cfg.layout, leads: { auto: true, map }, removedCustom: [kByu] });
      assert.strictEqual(r.status, 200);
      const after = await cfgOf(tA.id);
      assert.ok(!after.custom.some(m => m.key === kByu), 'o\'chirilgan maydon qaytib kelmadi');
      const d = await lead(tA.id, { name: 'Jasur', phone: phone(), 'Faoliyat turingiz?': 'Restoran', 'Xodimlar soni': '30', 'Oylik reklama byudjetingiz?': '10 mln' });
      const deal = await prisma.deal.findUnique({ where: { id: d.deal.id } });
      const cf = JSON.parse(deal.customFields);
      assert.strictEqual(cf[kSoha], 'Restoran', 'yangi savol eski maydonga');
      assert.ok(!Object.values(cf).includes('30'), '"Yozilmasin" — javob yozilmadi');
      assert.ok(String(deal.notes).includes('10 mln'), 'izohga yozildi: ' + deal.notes);
      assert.strictEqual((await cfgOf(tA.id)).custom.length, after.custom.length, 'yangi maydon ochilmadi');
    });

    await test('7. Avtomatik rejim o\'chiq: yangi savol savol nomi bilan saqlanadi va ro\'yxatga tushadi', async () => {
      const cfg = await cfgOf(tA.id);
      await patch({ fields: cfg.fields, custom: cfg.custom, layout: cfg.layout, leads: { auto: false, map: cfg.leads.map } });
      const d = await lead(tA.id, { name: 'Dilshod', phone: phone(), 'Qo\'shimcha istagingiz': 'Tezroq' });
      const cf = await cfOf(d.deal.id);
      assert.strictEqual(cf['Qo\'shimcha istagingiz'], 'Tezroq');
      const after = await cfgOf(tA.id);
      assert.strictEqual(after.custom.length, cfg.custom.length);
      assert.strictEqual(after.leads.map[dealFields.savolKaliti('Qo\'shimcha istagingiz')].t, '');
      await patch({ fields: after.fields, custom: after.custom, layout: after.layout, leads: { auto: true, map: after.leads.map } });
    });

    await test('8. Raqam turidagi maydon: "15 ta" → 15', async () => {
      const cfg = await cfgOf(tA.id);
      const num = { key: 'c_necha' + uniq, label: 'Necha kishi', type: 'number' };
      const map = { ...cfg.leads.map, [dealFields.savolKaliti('Necha kishi keladi?')]: { q: 'Necha kishi keladi?', t: num.key } };
      await patch({ fields: cfg.fields, custom: [...cfg.custom, num], layout: cfg.layout, leads: { auto: true, map } });
      const r = await leadFields.applyAnswers(tA.id, { 'Necha kishi keladi?': '15 ta' });
      assert.strictEqual(r.customFields[num.key], 15);
    });

    await test('9. Bir vaqtda 5 ta lead yangi savol bilan — bitta maydon', async () => {
      await Promise.all(Array.from({ length: 5 }, (_, i) => lead(tA.id, { name: 'Parallel ' + i, phone: phone(), 'Qaysi kurs qiziqtiradi?': 'Kurs ' + i })));
      const cfg = await cfgOf(tA.id);
      assert.strictEqual(cfg.custom.filter(m => m.label === 'Qaysi kurs qiziqtiradi').length, 1);
    });

    await test('10. Test lead hech narsa yaratmaydi; boshqa kompaniya sozlamasi toza', async () => {
      const before = (await cfgOf(tA.id)).custom.length;
      const r = await lead(tA.id, { source: 'TEST', name: 'Test Lead', phone: phone(), 'Mutlaqo yangi savol': 'x' });
      assert.strictEqual(r.isTest, true);
      assert.strictEqual((await cfgOf(tA.id)).custom.length, before);
      const b = await cfgOf(tB.id);
      assert.strictEqual(b.custom.length, 0);
      assert.deepStrictEqual(b.leads.map, {});
    });
  } finally {
    global.fetch = realFetch;
    if (server) server.kill();
    for (const t of [tA, tB]) {
      const w = { tenantId: t.id };
      const dealIds = (await prisma.deal.findMany({ where: w, select: { id: true } }).catch(() => [])).map(d => d.id);
      await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
      await prisma.dealStageHistory.deleteMany({ where: { dealId: { in: dealIds } } }).catch(() => {});
      await prisma.deal.deleteMany({ where: w }).catch(() => {});
      await prisma.contact.deleteMany({ where: w }).catch(() => {});
      await prisma.client.deleteMany({ where: w }).catch(() => {});
      await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
      const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
      await prisma.auditLogRaw.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: w }).catch(() => {});
      await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
      await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
      await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta lead maydonlari testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
