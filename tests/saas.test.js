const assert = require('assert');
const edition = require('../src/config/edition');
const { apiSuccess, apiError } = require('../src/utils/response');
const { parsePagination, buildPaginationMeta } = require('../src/utils/pagination');

async function runSaaSTests() {
  console.log('\n==================================================');
  console.log('🧪 RUNNING ENTERPRISE SAAS UNIT & INTEGRATION TESTS');
  console.log('==================================================\n');

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } catch (e) {
      console.error(`  ❌ [FAIL] ${name}: ${e.message}`);
      failed++;
    }
  }

  // Test 1: Tarif (edition) matritsasi
  // Ilgari bu yerda billingService'ning free/starter/pro/enterprise
  // ro'yxati tekshirilardi. Selo bir martalik to'lov bilan sotiladi,
  // billing moduli olib tashlandi — endi haqiqiy tarif manbasi
  // src/config/edition.js. Tekshirish ham o'sha yerga ko'chdi.
  await test('1. Tarif (edition) matritsasi', async () => {
    assert(Object.keys(edition.__EDITION_MODULES).includes(edition.EDITION),
      `EDITION noma'lum: ${edition.EDITION}`);

    // Ichki (sotilmaydigan) "selo" — aynan kelishilgan bo'limlar, ortiq ham kam ham emas
    if (edition.EDITION === 'selo') {
      const expected = ['dashboard', 'deals', 'clients', 'tasks', 'instagram', 'telegram', 'telephony', 'sms',
        'kpi', 'expenses', 'trello', 'history', 'payments', 'tariffs', 'multiCurrency', 'leadDedupe', 'dealSignals', 'dailyReport', 'ai', 'telephonyAi', 'settings', 'integrations'];
      assert.deepStrictEqual([...edition.modules].sort(), [...expected].sort(), 'selo bo\'limlari kelishilgan ro\'yxatdan farq qiladi');
      return;
    }

    // Har bir tarifda CRM yadrosi doim ochiq bo'lishi shart.
    ['dashboard', 'deals', 'clients', 'tasks'].forEach(m => {
      assert(edition.hasModule(m), `CRM yadrosi "${m}" ${edition.EDITION} tarifida yopiq`);
    });

    // Yuqori tarif imkoniyatlari pastroq tarifga sizib o'tmasin.
    if (edition.EDITION !== 'premium') {
      ['ai', 'telephonyAi', 'kpi', 'trello', 'extras', 'history', 'payments', 'tariffs', 'multiCurrency', 'leadDedupe', 'dealSignals', 'dailyReport'].forEach(m => {
        assert(!edition.hasModule(m), `"${m}" ${edition.EDITION} tarifiga kirmasligi kerak`);
      });
    }
    if (edition.EDITION === 'basic') {
      ['instagram', 'telegram', 'telephony', 'warehouse', 'expenses'].forEach(m => {
        assert(!edition.hasModule(m), `"${m}" Boshlang'ich tarifiga kirmasligi kerak`);
      });
    }
  });

  // Test 1b: Tarif TENANT darajasida — hasModule(name, tenant) tenant.plan'ga
  // qaraydi; noma'lum/bo'sh plan build tarifiga (EDITION) tushadi.
  await test('1b. Tarif tenant darajasida (plan → modullar)', async () => {
    assert.deepStrictEqual([...edition.PLANS].sort(), ['basic', 'premium', 'pro', 'quvur', 'selo']);
    assert(edition.hasModule('ai', { plan: 'premium' }) && !edition.hasModule('ai', { plan: 'pro' }) && !edition.hasModule('ai', 'basic'));
    assert(edition.hasModule('nasiya', 'basic') && !edition.hasModule('expenses', 'basic'));
    assert(edition.hasModule('history', 'selo') && !edition.hasModule('history', 'premium'));
    assert.strictEqual(edition.planOf({ tenant: { plan: 'pro' } }), 'pro', 'req.tenant orqali');
    assert.strictEqual(edition.planOf({ plan: 'legacy' }), edition.EDITION, 'noma\'lum plan → EDITION');
    assert.strictEqual(edition.labelFor('basic'), "Boshlang'ich");
    assert(edition.hasIntegration('eskiz', 'selo') && !edition.hasIntegration('eskiz', 'premium'));
    // AsyncLocalStorage: kontekst ichida argumentsiz chaqiruv ham tenantga qaraydi
    await edition.runWithTenant({ plan: 'basic' }, async () => {
      await new Promise(r => setTimeout(r, 1));
      assert(!edition.hasModule('expenses'), 'kontekst tenanti (basic) hisobga olinmadi');
      assert.strictEqual(edition.currentTenant().plan, 'basic');
    });
    assert.strictEqual(edition.currentTenant(), null);
    // requireModule tenant tarifiga qaraydi
    const mw = edition.requireModule('ai');
    let status = null, nexted = false;
    const res = { status(s) { status = s; return this; }, json() { return this; } };
    mw({ tenant: { plan: 'pro' }, originalUrl: '/api/ai', accepts: () => true }, res, () => { nexted = true; });
    assert.strictEqual(status, 404); assert(!nexted);
    mw({ tenant: { plan: 'premium' }, originalUrl: '/api/ai', accepts: () => true }, res, () => { nexted = true; });
    assert(nexted);
  });

  // Test 2: Pagination parsing
  await test('2. Pagination Parsing & Default Limits', async () => {
    const p1 = parsePagination({});
    assert.strictEqual(p1.page, 1);
    assert.strictEqual(p1.limit, 20);
    assert.strictEqual(p1.skip, 0);

    const p2 = parsePagination({ page: '3', limit: '50' });
    assert.strictEqual(p2.page, 3);
    assert.strictEqual(p2.limit, 50);
    assert.strictEqual(p2.skip, 100);

    const p3 = parsePagination({ page: '-5', limit: '9999' });
    assert.strictEqual(p3.page, 1);
    assert.strictEqual(p3.limit, 100); // capped at max limit
  });

  // Test 3: Pagination metadata calculation
  await test('3. Pagination Metadata Calculation', async () => {
    const meta = buildPaginationMeta(95, 2, 20);
    assert.strictEqual(meta.total, 95);
    assert.strictEqual(meta.page, 2);
    assert.strictEqual(meta.totalPages, 5);
    assert.strictEqual(meta.hasNext, true);
    assert.strictEqual(meta.hasPrev, true);
  });

  // Test 4: Response formatter envelope
  await test('4. Standard API Response Formatter Envelope', async () => {
    let capturedStatus = null;
    let capturedJson = null;

    const mockRes = {
      status(code) {
        capturedStatus = code;
        return this;
      },
      json(payload) {
        capturedJson = payload;
        return this;
      },
      req: { id: 'test-req-uuid-1234' }
    };

    apiSuccess(mockRes, { name: 'Test Deal' }, { page: 1, total: 1 });
    assert.strictEqual(capturedStatus, 200);
    assert.strictEqual(capturedJson.success, true);
    assert.strictEqual(capturedJson.data.name, 'Test Deal');
    assert.strictEqual(capturedJson.requestId, 'test-req-uuid-1234');

    apiError(mockRes, 'Validation Failed', 400, { phone: 'Invalid format' });
    assert.strictEqual(capturedStatus, 400);
    assert.strictEqual(capturedJson.success, false);
    assert.strictEqual(capturedJson.error.message, 'Validation Failed');
    assert.strictEqual(capturedJson.error.details.phone, 'Invalid format');
  });

  // Test 5: Request ID generation
  await test('5. Request Correlation ID Generation', async () => {
    const requestIdMiddleware = require('../src/middleware/requestId');
    let nextCalled = false;
    const req = { headers: {} };
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; }
    };

    requestIdMiddleware(req, res, () => { nextCalled = true; });
    assert(nextCalled);
    assert(req.id && typeof req.id === 'string' && req.id.length > 10);
    assert.strictEqual(res.headers['X-Request-Id'], req.id);
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

if (require.main === module) {
  runSaaSTests();
}

module.exports = runSaaSTests;
