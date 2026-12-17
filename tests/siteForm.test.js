/**
 * SAYT FORMASI testlari — saytdagi ariza formasidan lead qabul qilish.
 *
 *  • domen va sahifa manzilini tozalash, texnik maydonlar tashlanadi,
 *    UTM teglari sahifa manzilidan olinadi;
 *  • JSON (fetch) va oddiy HTML forma: lead "Sayt" manbasi bilan tushadi,
 *    oddiy formaga sahifa / xavfsiz qayta yo'naltirish qaytadi;
 *  • kalit noto'g'ri — 404; telefon yo'q — 400; yashirin maydon (bot) —
 *    "muvaffaqiyat", lekin saqlanmaydi; Tilda "test=test" — 200 ok;
 *  • bir xil mijoz ikki marta yuborsa — bitta kartochka;
 *  • domen cheklovi: begona sayt — 403, ruxsat etilgan — CORS bilan qabul;
 *  • begona saytga yo'naltirib bo'lmaydi (open redirect yo'q);
 *  • kalit yangilansa eski manzil ishlamaydi; sozlama API faqat admin;
 *  • IP bo'yicha tezlik chegarasi; tarifda integratsiya yo'q — 404.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const siteForm = require('../src/services/siteForm');
const { hasIntegration } = require('../src/config/edition');

const PORT = 3108; // 3104 — saas-registration.test.js bilan to'qnashmasin
const BASE = `http://127.0.0.1:${PORT}`;
const RATE = 40;

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(__dirname, '../src/server.js')], {
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'test', SITE_FORM_RATE_LIMIT: String(RATE) },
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

const post = (url, body, headers = {}) => fetch(BASE + url, {
  method: 'POST', redirect: 'manual',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const form = (url, fields, headers = {}) => post(url, new URLSearchParams(fields).toString(), {
  'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/xhtml+xml', ...headers
});

async function runSiteFormTests() {
  console.log('\n==================================================');
  console.log('🌐 RUNNING SITE FORM (SAYT FORMASI) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── Bazasiz mantiq ──
  await test('domen: protokol/www/yo\'l olib tashlanadi; noto\'g\'ri yozuv rad etiladi', async () => {
    assert.strictEqual(siteForm.normalizeHost('https://www.Selo.uz/aloqa?x=1'), 'selo.uz');
    assert.strictEqual(siteForm.normalizeHost('landing.selo.uz'), 'landing.selo.uz');
    assert.strictEqual(siteForm.normalizeHost('yaroqsiz'), null);
    assert.deepStrictEqual(siteForm.parseDomains('selo.uz, https://www.selo.uz/ , shop.uz'), ['selo.uz', 'shop.uz']);
    assert.throws(() => siteForm.parseDomains('selo.uz, <script>'), /noto'g'ri/);
    assert.ok(siteForm.hostAllowed('landing.selo.uz', ['selo.uz']));
    assert.ok(!siteForm.hostAllowed('evilselo.uz', ['selo.uz']), 'qo\'shni nom subdomen emas');
    assert.ok(siteForm.hostAllowed('har.qanday.uz', []), 'ro\'yxat bo\'sh — hamma sayt');
  });

  await test('maydonlar: texnik/yashirin maydonlar tashlanadi, UTM sahifa manzilidan olinadi', async () => {
    const out = siteForm.cleanPayload({
      name: ' Ali ', phone: '+998 90 123 45 67', _gotcha: '', _redirect: 'https://x.uz', source: 'TEST',
      'g-recaptcha-response': 'abc', xizmat: ['CRM', 'Sayt'], bosh: '', tranid: '777:1', formid: 'form1'
    }, { referer: 'https://selo.uz/narxlar?utm_source=instagram&utm_campaign=kuz' });
    assert.strictEqual(out.name, 'Ali');
    assert.strictEqual(out.xizmat, 'CRM, Sayt');
    assert.strictEqual(out.lead_id, 'site-777:1', 'Tilda tranid — qayta yuborishni tanish uchun');
    assert.strictEqual(out['UTM manba'], 'instagram');
    assert.strictEqual(out['UTM kampaniya'], 'kuz');
    assert.strictEqual(out[siteForm.PAGE_LABEL], 'https://selo.uz/narxlar?utm_source=instagram&utm_campaign=kuz');
    assert.strictEqual(siteForm.cleanPayload({ utm_medium: 'cpc' })['UTM kanal'], 'cpc', 'formadagi UTM ham nomlanadi');
    for (const k of ['_gotcha', '_redirect', 'source', 'g-recaptcha-response', 'bosh', 'tranid', 'formid']) {
      assert.ok(!(k in out), `${k} tashlanishi kerak`);
    }
    assert.ok(siteForm.isProbe({ test: 'test' }));
    assert.ok(siteForm.isBot({ _gotcha: 'http://spam' }));
    assert.ok(!siteForm.isBot({ _gotcha: '' }));
  });

  await test('maydonlar: ruscha/konstruktor nomlari, ichma-ich forma — telefon va ism topiladi', async () => {
    const cases = [
      [{ 'Имя': 'Али', 'Телефон': '+998 90 123 45 67' }, 'Али', '+998 90 123 45 67'],
      [{ 'Ваше имя': 'Вали', 'Номер телефона': '90 123 45 67', 'Комментарий': 'перезвоните' }, 'Вали', '90 123 45 67'],
      [{ fio: 'Ali', mobile: '901234567' }, 'Ali', '901234567'],
      [{ 'your-name': 'Ali', 'your-phone': '+998901234567', 'company_name': 'Selo' }, 'Ali', '+998901234567'],
      [{ fields: { name: { value: 'Ali', title: 'Ism' }, phone: { value: '+998901234567', title: 'Telefon' } } }, 'Ali', '+998901234567'],
      [{ data: [{ name: 'ism', value: 'Ali' }, { name: 'tel', value: '93 111 22 33' }] }, 'Ali', '93 111 22 33'],
      [{ 'Mijoz': 'Ali', 'Aloqa uchun': '+998 (97) 000-11-22' }, 'Ali', '+998 (97) 000-11-22']
    ];
    for (const [input, name, phone] of cases) {
      const out = siteForm.cleanPayload(input);
      assert.strictEqual(out.name, name, JSON.stringify(input));
      assert.strictEqual(out.phone, phone, JSON.stringify(input));
    }
    const c = siteForm.cleanPayload({ 'Ваше имя': 'Вали', 'Номер телефона': '90 123 45 67', 'Комментарий': 'перезвоните', 'company_name': 'X' });
    assert.strictEqual(c['Комментарий'], 'перезвоните', 'qolgan maydonlar saqlanadi');
    assert.ok(!('Номер телефона' in c), 'telefon ikki marta yozilmaydi');
    assert.ok(!siteForm.looksLikePhone('2026'), 'yil telefon emas');
    assert.ok(!siteForm.looksLikePhone('12345678901234567890'), 'uzun raqam telefon emas');
    assert.deepStrictEqual(siteForm.parseTextBody('{"name":"A","phone":"1"}'), { name: 'A', phone: '1' });
    assert.deepStrictEqual(siteForm.parseTextBody('name=A&phone=1'), { name: 'A', phone: '1' });
    assert.deepStrictEqual(siteForm.parseTextBody('{buzilgan'), {});
  });

  // Trunk: tarif TENANT darajasida (Tenant.plan). Sayt formasi 'selo' tarifida;
  // build tarifi (EDITION) emas, test tenanti shu tarif bilan yaratiladi.
  const PLAN = 'selo';
  if (!hasIntegration('website', PLAN)) {
    await test('tarifda integratsiya yo\'q — manzil 404', async () => {
      let server = null;
      try {
        server = await startServer();
        const r = await post('/api/webhook/site/sf_aaaaaaaaaaaaaaaaaaaaaaaa', { name: 'A', phone: '+998901234567' });
        assert.strictEqual(r.status, 404);
      } finally { if (server) server.kill(); }
    });
    console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
    if (failed > 0) throw new Error(`${failed} ta sayt formasi testi yiqildi`);
    return;
  }

  // ── Baza va server bilan ──
  const stamp = Date.now();
  const uniq = String(stamp).slice(-7);
  const t1 = await prisma.tenant.create({ data: { name: 'SF test ' + stamp, slug: 'sf-test-' + stamp, plan: PLAN } });
  // Integratsiyasi yo'q tarifdagi korxona — uning kaliti ishlamasligi kerak
  const NO_SITE_PLAN = ['basic', 'pro', 'premium'].find(pl => !hasIntegration('website', pl));
  const t2 = NO_SITE_PLAN ? await prisma.tenant.create({ data: { name: 'SF nosite ' + stamp, slug: 'sf-nosite-' + stamp, plan: NO_SITE_PLAN } }) : null;
  const tenantIds = [t1.id, ...(t2 ? [t2.id] : [])];
  const ALL = prisma.ALL_PERIODS;
  let server = null;

  try {
    const admin = await prisma.user.create({ data: { tenantId: t1.id, role: 'admin', email: `sf-a-${stamp}@test.local`, fullName: 'SF admin', password: 'x', isActive: true } });
    const op = await prisma.user.create({ data: { tenantId: t1.id, role: 'operator', email: `sf-o-${stamp}@test.local`, fullName: 'SF op', password: 'x', isActive: true } });
    const pl = await prisma.pipeline.create({ data: { tenantId: t1.id, name: 'Asosiy', isDefault: true } });
    const sNew = await prisma.pipelineStage.create({ data: { tenantId: t1.id, pipelineId: pl.id, name: 'Yangi', kind: 'new', order: 1 } });
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const auth = (u) => ({ Authorization: `Bearer ${sign(u)}` });

    server = await startServer();
    // Server fonda ID sekvensiyalarini moslaydi — u tugaguncha kutamiz
    await new Promise(r => setTimeout(r, 4000));

    const cfg = await siteForm.getConfig(t1.id);
    assert.ok(/^sf_/.test(cfg.key));
    const URL1 = '/api/webhook/site/' + cfg.key;
    const deals = () => prisma.deal.findMany({ where: { tenantId: t1.id, ...ALL }, orderBy: { id: 'asc' } });

    await test('sozlama API: admin kalit va manzilni oladi, operator — yo\'q', async () => {
      const r = await fetch(BASE + '/api/settings/site-form', { headers: auth(admin) });
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      assert.strictEqual(j.key, cfg.key, 'kalit bir marta yaratiladi, qayta so\'rovda o\'zgarmaydi');
      assert.strictEqual(j.path, URL1);
      assert.strictEqual(j.received, 0);
      const r2 = await fetch(BASE + '/api/settings/site-form', { headers: auth(op) });
      assert.strictEqual(r2.status, 403);
    });

    await test('JSON (fetch): lead "Sayt" manbasi bilan, javoblar va sahifa kartochkada', async () => {
      const r = await post(URL1, { name: 'Vali Saytov', phone: '90 ' + uniq, xizmat: 'CRM', _page: 'https://selo.uz/?utm_source=google' },
        { Origin: 'https://selo.uz' });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
      assert.strictEqual(r.headers.get('access-control-allow-credentials'), null, 'cookie hech qachon ochilmaydi');
      const j = await r.json();
      assert.strictEqual(j.success, true);
      assert.ok(!('dealId' in j), 'ichki ID tashqariga chiqmaydi');
      const ds = await deals();
      assert.strictEqual(ds.length, 1);
      assert.strictEqual(ds[0].source, 'sayt');
      assert.strictEqual(ds[0].stageId, sNew.id);
      assert.strictEqual(ds[0].productName, 'CRM', 'formadagi xizmat/mahsulot nomi');
      const cf = JSON.parse(ds[0].customFields);
      // "xizmat" savoli "Mahsulot nomi"ga biriktiriladi (leadFields) — alohida takrorlanmaydi
      assert.strictEqual(cf.xizmat, undefined);
      assert.strictEqual(cf['UTM manba'], 'google');
      assert.ok(cf[siteForm.PAGE_LABEL].startsWith('https://selo.uz/'));
      const c = await prisma.client.findUnique({ where: { id: ds[0].clientId } });
      assert.strictEqual(c.name, 'Vali Saytov');
      assert.strictEqual(c.city, null, 'sahifa URL\'i mijoz manziliga yozilmaydi');
      assert.strictEqual(c.address, null);
      assert.ok(c.phone.endsWith(uniq));
    });

    await test('o\'sha mijoz yana yuborsa — yangi kartochka ochilmaydi', async () => {
      const r = await post(URL1, { name: 'Vali', phone: '+99890' + uniq, xizmat: 'Sayt', form_name: 'Narxlar sahifasi' });
      assert.strictEqual(r.status, 200);
      assert.strictEqual((await deals()).length, 1);
    });

    await test('oddiy HTML forma: rahmat sahifasi; _redirect faqat o\'sha saytga', async () => {
      const r = await form(URL1, { ism: 'Hasan', telefon: '+99893' + uniq }, { Referer: 'https://selo.uz/aloqa' });
      assert.strictEqual(r.status, 200);
      assert.ok(/text\/html/.test(r.headers.get('content-type')));
      const html = await r.text();
      assert.ok(html.includes('Arizangiz qabul qilindi'));
      assert.ok(html.includes('href="https://selo.uz/aloqa"'), 'saytga qaytish havolasi');
      const r2 = await form(URL1, { ism: 'Husan', telefon: '+99894' + uniq, _redirect: 'https://selo.uz/rahmat' }, { Origin: 'https://selo.uz' });
      assert.strictEqual(r2.status, 303);
      assert.strictEqual(r2.headers.get('location'), 'https://selo.uz/rahmat');
      // Begona saytga yo'naltirib bo'lmaydi
      const r3 = await form(URL1, { ism: 'Fishing', telefon: '+99895' + uniq, _redirect: 'https://evil.example/login' }, { Origin: 'https://selo.uz' });
      assert.strictEqual(r3.status, 200, 'yo\'naltirish o\'rniga rahmat sahifasi');
      const ds = await deals();
      assert.strictEqual(ds.length, 4);
      assert.strictEqual(ds[1].productName, 'Sayt formasi', 'mahsulot ko\'rsatilmasa — "Sayt formasi"');
      assert.strictEqual(ds[1].source, 'sayt');
    });

    if (t2) {
      await test(`tarif tenantdan: '${NO_SITE_PLAN}' korxona kaliti — 404, lead yaratilmaydi`, async () => {
        const cfg2 = await siteForm.getConfig(t2.id);
        const r = await post('/api/webhook/site/' + cfg2.key, { name: 'Tarifsiz', phone: '+99897' + uniq });
        assert.strictEqual(r.status, 404);
        assert.strictEqual(await prisma.deal.count({ where: { tenantId: t2.id, ...ALL } }), 0);
        const o = await fetch(BASE + '/api/webhook/site/' + cfg2.key, { method: 'OPTIONS', headers: { Origin: 'https://selo.uz' } });
        assert.strictEqual(o.status, 404);
      });
    }

    await test('telefon yo\'q — 400 (lead yaratilmaydi); kalit noto\'g\'ri — 404', async () => {
      const before = (await deals()).length;
      const r = await post(URL1, { name: 'Telefonsiz' });
      assert.strictEqual(r.status, 400);
      assert.ok(/Telefon/.test((await r.json()).error));
      const r2 = await post('/api/webhook/site/sf_notogrikalit000000000000', { name: 'A', phone: '+998901112233' });
      assert.strictEqual(r2.status, 404);
      const r3 = await post('/api/webhook/site/' + encodeURIComponent("' OR 1=1 --"), { name: 'A', phone: '+998901112233' });
      assert.strictEqual(r3.status, 404);
      assert.strictEqual((await deals()).length, before);
    });

    await test('bot (yashirin maydon) — 200, lekin saqlanmaydi; Tilda "test=test" — ok', async () => {
      const before = (await deals()).length;
      const r = await post(URL1, { name: 'Bot', phone: '+99897' + uniq, _gotcha: 'http://spam.example' });
      assert.strictEqual(r.status, 200);
      const p = await form(URL1, { test: 'test' }, { Accept: '*/*' });
      assert.strictEqual(p.status, 200);
      assert.strictEqual(await p.text(), 'ok');
      assert.strictEqual((await deals()).length, before);
    });

    await test('CORS preflight (JSON fetch uchun) — ruxsat', async () => {
      const r = await fetch(BASE + URL1, { method: 'OPTIONS', headers: { Origin: 'https://boshqa.uz', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
      assert.strictEqual(r.status, 204);
      assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
      assert.ok(/POST/.test(r.headers.get('access-control-allow-methods')));
    });

    await test('turli forma ko\'rinishlari: ruscha nomlar, multipart (fayl bilan), text/plain, Elementor', async () => {
      const before = (await deals()).length;
      // 1) Ruscha nomli oddiy forma
      const r1 = await post(URL1, { 'Ваше имя': 'Руслан', 'Номер телефона': '91 ' + uniq.slice(0, 3) + ' ' + uniq.slice(3) });
      assert.strictEqual(r1.status, 200, 'ruscha nomlar');
      // 2) multipart/form-data (FormData) + fayl maydoni — fayl tashlab yuboriladi
      const fd = new FormData();
      fd.append('name', 'Multipart');
      fd.append('phone', '+99892' + uniq);
      fd.append('rezyume', new Blob(['salom']), 'cv.txt');
      const r2 = await fetch(BASE + URL1, { method: 'POST', body: fd });
      assert.strictEqual(r2.status, 200, 'multipart');
      // 3) text/plain ichida JSON (sendBeacon / no-cors fetch)
      const r3 = await fetch(BASE + URL1, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ name: 'Beacon', phone: '+99871' + uniq }) });
      assert.strictEqual(r3.status, 200, 'text/plain');
      // 4) WordPress Elementor: fields[...][value]
      const r4 = await form(URL1, { 'form_fields[name]': 'Elementor', 'form_fields[phone]': '+99877' + uniq }, { Accept: '*/*' });
      assert.strictEqual(r4.status, 200, 'elementor');
      const r5 = await form(URL1, { 'fields[ism][value]': 'Elementor2', 'fields[ism][title]': 'Ism', 'fields[tel][value]': '+99878' + uniq, 'fields[tel][title]': 'Telefon' }, { Accept: '*/*' });
      assert.strictEqual(r5.status, 200, 'elementor (value/title)');
      const ds = await deals();
      assert.strictEqual(ds.length, before + 5);
      const clients = await prisma.client.findMany({ where: { id: { in: ds.slice(-5).map(d => d.clientId) } } });
      const byName = Object.fromEntries(clients.map(c => [c.name, c.phone]));
      assert.strictEqual(byName['Руслан'], '+99891' + uniq, 'mahalliy raqam +998 bilan saqlanadi');
      assert.strictEqual(byName['Multipart'], '+99892' + uniq);
      assert.strictEqual(byName['Beacon'], '+99871' + uniq);
      assert.ok(byName['Elementor'] && byName['Elementor2'], 'Elementor formalari');
      assert.ok(ds.slice(-5).every(d => d.source === 'sayt'));
    });

    await test('rad etilgan ariza sababi Integratsiyalar sahifasida ko\'rinadi (qiymatlarsiz)', async () => {
      const r = await post(URL1, { 'Ваше имя': 'Telefonsiz', 'Почта': 'a@b.uz' }, { Origin: 'https://selo.uz' });
      assert.strictEqual(r.status, 400);
      const j = await (await fetch(BASE + '/api/settings/site-form', { headers: auth(admin) })).json();
      assert.ok(j.lastError, 'oxirgi xato qaytadi');
      assert.ok(/telefon/.test(j.lastError.reason));
      assert.deepStrictEqual(j.lastError.fields, ['Ваше имя', 'Почта']);
      assert.strictEqual(j.lastError.from, 'selo.uz');
      assert.ok(!JSON.stringify(j.lastError).includes('a@b.uz'), 'qiymatlar saqlanmaydi');
      // Keyingi muvaffaqiyatli ariza — xato endi ko'rsatilmaydi
      await new Promise(res => setTimeout(res, 20));
      assert.strictEqual((await post(URL1, { name: 'Tuzaldi', phone: '+99833' + uniq })).status, 200);
      const j2 = await (await fetch(BASE + '/api/settings/site-form', { headers: auth(admin) })).json();
      assert.strictEqual(j2.lastError, null);
    });

    await test('domen cheklovi: begona sayt — 403, ruxsat etilgan (va subdomeni) — qabul', async () => {
      const bad = await fetch(BASE + '/api/settings/site-form', { method: 'PATCH', headers: { ...auth(admin), 'Content-Type': 'application/json' }, body: JSON.stringify({ domains: 'selo.uz, <b>' }) });
      assert.strictEqual(bad.status, 400);
      const s = await fetch(BASE + '/api/settings/site-form', { method: 'PATCH', headers: { ...auth(admin), 'Content-Type': 'application/json' }, body: JSON.stringify({ domains: 'https://www.selo.uz/' }) });
      assert.strictEqual(s.status, 200);
      assert.deepStrictEqual((await s.json()).domains, ['selo.uz']);
      const before = (await deals()).length;
      const r = await post(URL1, { name: 'Begona', phone: '+99899' + uniq }, { Origin: 'https://evil.example' });
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.headers.get('access-control-allow-origin'), null, 'begona saytga CORS ochilmaydi');
      const r0 = await post(URL1, { name: 'Manbasiz', phone: '+99899' + uniq });
      assert.strictEqual(r0.status, 403, 'cheklov bor — Origin/Referer\'siz ham rad');
      const r2 = await post(URL1, { name: 'Landing', phone: '+99899' + uniq }, { Origin: 'https://landing.selo.uz' });
      assert.strictEqual(r2.status, 200);
      assert.strictEqual(r2.headers.get('access-control-allow-origin'), 'https://landing.selo.uz');
      assert.strictEqual((await deals()).length, before + 1);
      await fetch(BASE + '/api/settings/site-form', { method: 'PATCH', headers: { ...auth(admin), 'Content-Type': 'application/json' }, body: JSON.stringify({ domains: '' }) });
    });

    await test('Tahlil: saytdan kelgan lidlar "Sayt orqali" kanalida sanaladi', async () => {
      const r = await fetch(BASE + '/api/dashboard/kpis', { headers: auth(admin) });
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      const k = j.kpis || j.data || j;
      const n = (await deals()).filter(d => d.source === 'sayt').length;
      assert.ok(n >= 5);
      assert.strictEqual(k.sourceBreakdown.sayt.leads, n);
      assert.strictEqual(k.sourcesCount.sayt, n);
      assert.strictEqual(k.sourceBreakdown.target.leads, 0, 'sayt lidi Target\'ga qo\'shilmaydi');
    });

    await test('kalit yangilansa eski manzil ishlamaydi, yangisi ishlaydi; hisob ko\'rinadi', async () => {
      const r = await fetch(BASE + '/api/settings/site-form/rotate', { method: 'POST', headers: auth(admin) });
      assert.strictEqual(r.status, 200);
      const j = await r.json();
      assert.notStrictEqual(j.key, cfg.key);
      assert.ok(j.received >= 4 && j.lastAt, 'tushgan lidlar soni va oxirgi vaqt');
      assert.strictEqual((await post(URL1, { name: 'Eski', phone: '+99888' + uniq })).status, 404);
      assert.strictEqual((await post(j.path, { name: 'Yangi', phone: '+99888' + uniq })).status, 200);
      const settingsJson = await (await fetch(BASE + '/api/settings', { headers: auth(op) })).text();
      assert.ok(!settingsJson.includes(j.key), 'kalit umumiy sozlamalar javobida chiqmaydi');
    });

    await test('tezlik chegarasi: bitta IP\'dan ko\'p ariza — 429 (CORS bilan)', async () => {
      const key = (await siteForm.getConfig(t1.id)).key;
      let last = null;
      for (let i = 0; i < RATE + 2; i++) {
        last = await post('/api/webhook/site/' + key, { name: 'Spam' });
        if (last.status === 429) break;
      }
      assert.strictEqual(last.status, 429);
      assert.strictEqual(last.headers.get('access-control-allow-origin'), '*', 'sayt xabarni o\'qiy oladi');
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId: { in: tenantIds } };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.dealStageHistory.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.contact.deleteMany({ where: w }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta sayt formasi testi yiqildi`);
}

if (require.main === module) {
  runSiteFormTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runSiteFormTests;
