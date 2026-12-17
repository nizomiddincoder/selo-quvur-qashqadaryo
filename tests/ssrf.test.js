/**
 * SSRF himoyasi regressiya testi (INT-02 / INT-05) — src/utils/safeFetch.js.
 * Tarmoqqa chiqmaydi: faqat ichki manzillar rad etilishini tekshiradi.
 */
const assert = require('assert');
const { safeFetch, isPrivateIp } = require('../src/utils/safeFetch');

async function runSsrfTests() {
  console.log('\n🛡️  RUNNING SSRF GUARD TESTS\n');
  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }
  await test('Ichki/rezerv IP manzillar aniqlanadi', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1']) {
      assert.strictEqual(isPrivateIp(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2a00:1450:4001::1']) assert.strictEqual(isPrivateIp(ip), false, ip);
  });
  await test('Metadata, localhost, qisqa IP va boshqa sxemalar rad etiladi', async () => {
    for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:5432/', 'http://127.1/', 'http://[::1]/', 'http://0x7f000001/', 'file:///etc/passwd', 'gopher://127.0.0.1/', 'http://user:pw@example.com/']) {
      await assert.rejects(() => safeFetch(u, { timeoutMs: 3000 }), undefined, u);
    }
  });
  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(`${failed} ta SSRF testi yiqildi`);
}
module.exports = runSsrfTests;
if (require.main === module) runSsrfTests().then(() => process.exit(0)).catch(() => process.exit(1));
