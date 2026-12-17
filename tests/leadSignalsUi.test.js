/**
 * Lid taymeri (brauzer mantig'i) — public/js/leadSignals.js
 *  • qisqa ko'rinish: "45s", "12 daq", "3 soat", "2 kun";
 *  • rang: yashil < 10 daq ≤ sariq < 30 daq ≤ qizil (+pulsatsiya faqat ishlayotganda);
 *    chegaralar sozlamadan;
 *  • keyingi qo'ng'iroq taklifi Toshkent vaqti bo'yicha (kompyuter vaqt zonasidan qat'i nazar);
 *  • "Ko'tarmadi" bosqichini kind yoki nomdan tanish.
 */
const assert = require('assert');
const LS = require('../public/js/leadSignals');

async function runLeadSignalsUiTests() {
  console.log('\n==================================================');
  console.log('⏱️  RUNNING LEAD TIMER UI TESTS');
  console.log('==================================================\n');
  let passed = 0, failed = 0;
  const test = (name, fn) => { try { fn(); console.log(`  ✅ [PASS] ${name}`); passed++; } catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; } };
  const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;

  test('format: 45s / 12 daq / 3 soat / 2 kun; manfiy → 0s', () => {
    assert.strictEqual(LS.format(45 * S), '45s');
    assert.strictEqual(LS.format(59 * S + 999), '59s');
    assert.strictEqual(LS.format(60 * S), '1 daq');
    assert.strictEqual(LS.format(12 * M + 30 * S), '12 daq');
    assert.strictEqual(LS.format(3 * H + 59 * M), '3 soat');
    assert.strictEqual(LS.format(2 * D + 5 * H), '2 kun');
    assert.strictEqual(LS.format(-5000), '0s', 'soat farqi bo\'lsa ham manfiy chiqmaydi');
  });

  test('rang: 10 daqiqagacha yashil, 10–30 sariq, 30+ qizil; pulsatsiya faqat ishlayotganda', () => {
    assert.strictEqual(LS.colorClass(9 * M + 59 * S, true), 'lt-green');
    assert.strictEqual(LS.colorClass(10 * M, true), 'lt-yellow');
    assert.strictEqual(LS.colorClass(29 * M, true), 'lt-yellow');
    assert.strictEqual(LS.colorClass(30 * M, true), 'lt-red lt-pulse');
    assert.strictEqual(LS.colorClass(45 * M, false), 'lt-red', 'to\'xtagan taymer pulsatsiyasiz');
  });

  test('rang chegaralari sozlamadan', () => {
    const cfg = { timer: { greenMin: 5, redMin: 15 } };
    assert.strictEqual(LS.colorClass(6 * M, true, cfg), 'lt-yellow');
    assert.strictEqual(LS.colorClass(15 * M, true, cfg), 'lt-red lt-pulse');
  });

  test('"Ko\'tarmadi" bosqichi: kind yoki nom bo\'yicha', () => {
    assert.ok(LS.isNoAnswerStage({ kind: 'no_answer', name: 'Boshqa nom' }));
    assert.ok(!LS.isNoAnswerStage({ kind: 'callback', name: "Ko'tarmadi" }), 'kind ustun turadi');
    assert.ok(LS.isNoAnswerStage({ name: "Ko'tarmadi" }));
    assert.ok(LS.isNoAnswerStage({ name: 'Telefon javob bermadi' }));
    assert.ok(!LS.isNoAnswerStage({ name: 'Peregavor' }));
    assert.ok(!LS.isNoAnswerStage(null));
  });

  test('keyingi qo\'ng\'iroq taklifi — Toshkent vaqti (UTC+5) bilan', () => {
    // 2026-10-20 09:10 UTC = 14:10 Toshkent → 15:15
    let r = LS.nextCallDefaults(Date.UTC(2026, 9, 20, 9, 10));
    assert.deepStrictEqual(r, { date: '2026-10-20', time: '15:15', min: '2026-10-20' });
    // 14:00 UTC = 19:00 Toshkent → ertaga 10:00
    r = LS.nextCallDefaults(Date.UTC(2026, 9, 20, 14, 0));
    assert.deepStrictEqual(r, { date: '2026-10-21', time: '10:00', min: '2026-10-20' });
    // 19:30 UTC = ertasi 00:30 Toshkent → sana Toshkent bo'yicha (UTC bo'yicha emas)
    r = LS.nextCallDefaults(Date.UTC(2026, 9, 20, 19, 30));
    assert.strictEqual(r.min, '2026-10-21');
    assert.strictEqual(r.date, '2026-10-21');
    // 18:50 Toshkent → 19:50 (to'liq soatga yaxlitlash: 19:50 → 20:00)
    r = LS.nextCallDefaults(Date.UTC(2026, 9, 20, 13, 50));
    assert.deepStrictEqual(r, { date: '2026-10-20', time: '20:00', min: '2026-10-20' });
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta taymer UI testi yiqildi`);
}

if (require.main === module) {
  runLeadSignalsUiTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runLeadSignalsUiTests;
