/**
 * XODIMLAR ONLAYN ISH VAQTI — faqat haqiqiy ma'lumot.
 *
 *  • bugun kirmagan xodim — "Bugun kirmagan" (to'qilgan kelish vaqti va
 *    soatlar bilan "Aktiv" emas);
 *  • 3,5 daqiqadan ko'p signal yo'q — "Offline", oxirgi signal vaqti bilan;
 *  • 0 soniya — 0 (soxta qiymat qo'yilmaydi); faollik foizi haqiqiy;
 *  • bir nechta yorliq: yashirin yorliqning "tanaffus" signali aktiv
 *    yorliqdagi ish vaqtini buzmaydi; bitta yorliq yopilsa holat o'zgarmaydi;
 *  • birinchi signal vaqt "sovg'a" qilmaydi.
 */
require('dotenv').config();
const assert = require('assert');
const prisma = require('../src/config/database');
const { recordHeartbeat, getLiveOperatorPresence, getTodayStr } = require('../src/services/activityService');

async function runOperatorPresenceRealTests() {
  console.log('\n==================================================');
  console.log('🟢 RUNNING OPERATOR PRESENCE (REAL DATA) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  const stamp = Date.now();
  const t1 = await prisma.tenant.create({ data: { name: 'OP test ' + stamp, slug: 'op-test-' + stamp } });
  const today = getTodayStr();
  const ago = (ms) => new Date(Date.now() - ms);

  try {
    const mk = (n, role = 'operator') => prisma.user.create({ data: { tenantId: t1.id, role, email: `op-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const targetolog = await mk('Targetolog');
    const qodirxon = await mk('Qodirxon');
    const abdumalik = await mk('Abdumalik');
    const yangi = await mk('Yangi');
    const sess = (u, data) => prisma.userSessionLog.create({ data: { tenantId: t1.id, userId: u.id, date: today, ...data } });
    await sess(qodirxon, { firstLogin: ago(2 * 3600e3), lastPing: ago(20e3), status: 'active', activeSeconds: 3600, idleSeconds: 600, totalActions: 42 });
    await sess(abdumalik, { firstLogin: ago(5 * 3600e3), lastPing: ago(10 * 60e3), status: 'active', activeSeconds: 7200, idleSeconds: 1800 });
    await sess(yangi, { firstLogin: ago(10e3), lastPing: ago(10e3), status: 'active', activeSeconds: 0, idleSeconds: 0 });

    const r = await getLiveOperatorPresence(t1.id);
    const O = Object.fromEntries(r.operators.map(o => [o.name, o]));

    await test('bugun kirmagan xodim — "Bugun kirmagan", soxta vaqt va soatlarsiz', async () => {
      const t = O.Targetolog;
      assert.strictEqual(t.status, 'offline');
      assert.strictEqual(t.notToday, true);
      assert.strictEqual(t.firstLoginTime, null);
      assert.deepStrictEqual([t.onlineSec, t.activeSec, t.idleSec, t.activeWorkRatio, t.totalActions], [0, 0, 0, 0, 0]);
    });

    await test('signal kelib turgan xodim — haqiqiy vaqtlar va faollik foizi', async () => {
      const q = O.Qodirxon;
      assert.strictEqual(q.status, 'active');
      assert.deepStrictEqual([q.onlineSec, q.activeSec, q.idleSec], [4200, 3600, 600]);
      assert.strictEqual(q.activeWorkRatio, 86);
      assert.strictEqual(q.totalActions, 42);
      assert.ok(/^\d{2}:\d{2}$/.test(q.firstLoginTime));
    });

    await test('10 daqiqa signal yo\'q — "Offline" (oxirgi signal vaqti bilan), "Aktiv" emas', async () => {
      const a = O.Abdumalik;
      assert.strictEqual(a.status, 'offline');
      assert.strictEqual(a.notToday, false);
      assert.ok(/^\d{2}:\d{2}$/.test(a.lastSeen));
      assert.strictEqual(a.onlineSec, 9000, 'bugun ishlagan vaqti saqlanadi');
    });

    await test('0 soniya — 0 (soxta qiymat qo\'yilmaydi)', async () => {
      assert.deepStrictEqual([O.Yangi.onlineSec, O.Yangi.activeWorkRatio], [0, 0]);
    });

    await test('jami: aktiv / tanaffus / offline haqiqiy sanaladi; tartib — aktivlar tepada', async () => {
      assert.deepStrictEqual([r.summary.totalActive, r.summary.totalIdle, r.summary.totalOffline], [2, 0, 2]);
      assert.deepStrictEqual(r.operators.map(o => o.name), ['Qodirxon', 'Yangi', 'Abdumalik', 'Targetolog']);
    });

    await test('birinchi signal vaqt "sovg\'a" qilmaydi', async () => {
      const u = await mk('Birinchi');
      const s = await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: false, action: 'page_load' });
      assert.deepStrictEqual([s.activeSeconds, s.idleSeconds, s.status], [0, 0, 'active']);
    });

    await test('kelish vaqti: aktiv boshlangan kunda ikkinchi signalda siljimaydi', async () => {
      const u = await mk('Kelish');
      const s1 = await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: false, action: 'page_load' });
      await prisma.userSessionLog.update({ where: { id: s1.id }, data: { lastPing: ago(30e3) } });
      const s2 = await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: false });
      assert.strictEqual(new Date(s2.firstLogin).getTime(), new Date(s1.firstLogin).getTime());
      assert.strictEqual(s2.activeSeconds, 30);
    });

    await test('bir nechta yorliq: yashirin yorliqning "tanaffus" signali aktiv ish vaqtini buzmaydi', async () => {
      const u = await mk('IkkiYorliq');
      await sess(u, { firstLogin: ago(3600e3), lastPing: ago(30e3), lastActiveAt: ago(10e3), status: 'active', activeSeconds: 100, idleSeconds: 0 });
      const s1 = await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: true });
      assert.strictEqual(s1.status, 'active', 'boshqa yorliq aktiv');
      assert.strictEqual(s1.activeSeconds, 130);
      assert.strictEqual(s1.idleSeconds, 0);
      // Haqiqatan hech qaysi yorliqda harakat yo'q — tanaffus
      await prisma.userSessionLog.update({ where: { id: s1.id }, data: { lastPing: ago(30e3), lastActiveAt: ago(60e3) } });
      const s2 = await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: true });
      assert.strictEqual(s2.status, 'idle');
      assert.strictEqual(s2.idleSeconds, 30);
    });

    await test('bitta yorliq yopildi, boshqasi aktiv — holat "Aktiv"ligicha qoladi', async () => {
      const u = await mk('Yopildi');
      await sess(u, { firstLogin: ago(3600e3), lastPing: ago(5e3), lastActiveAt: ago(5e3), status: 'active', activeSeconds: 50, idleSeconds: 0 });
      await recordHeartbeat({ userId: u.id, tenantId: t1.id, isIdle: true, action: 'unload' });
      const s = await prisma.userSessionLog.findFirst({ where: { userId: u.id, date: today } });
      assert.strictEqual(s.status, 'active');
    });

    await test('boshqa kompaniya xodimlari aralashmaydi', async () => {
      const t2 = await prisma.tenant.create({ data: { name: 'OP test2 ' + stamp, slug: 'op-test2-' + stamp } });
      try {
        const r2 = await getLiveOperatorPresence(t2.id);
        assert.strictEqual(r2.operators.length, 0);
      } finally { await prisma.tenant.delete({ where: { id: t2.id } }).catch(() => {}); }
    });
  } finally {
    const users = (await prisma.user.findMany({ where: { tenantId: t1.id }, select: { id: true } })).map(u => u.id);
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: users } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId: t1.id } }).catch(() => {});
    await prisma.tenant.delete({ where: { id: t1.id } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta onlayn ish vaqti testi yiqildi`);
}

if (require.main === module) {
  runOperatorPresenceRealTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = runOperatorPresenceRealTests;
