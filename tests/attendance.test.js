/**
 * DAVOMAT (HR) TESTLARI — hisob mantig'i va kirish nazorati.
 *
 * tests/accessControl2.test.js bilan bir xil uslub: haqiqiy server alohida
 * portda ishga tushadi, alohida tenant ichida admin va operatorlar
 * yaratiladi. Tekshiriladi:
 *   - sof hisob: o'z vaqtida / muhlat bo'yicha kechikish / kelmadi /
 *     dam kuni / qo'lda tuzatish ustunligi / Toshkent vaqti
 *   - view_all'siz operator /day va /month da faqat o'zini ko'radi
 *   - attendance.edit'siz PUT → 403, boshqa tenant xodimi → 404
 *   - sozlama tekshiruvi noto'g'ri vaqtni rad etadi
 *   - Excel eksport admin uchun xlsx qaytaradi
 * Modul tarifda o'chiq bo'lsa — marshrutlar 404 qaytarishi tekshiriladi.
 *
 * Test ma'lumotlari oxirida o'chiriladi.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion } = require('../src/middleware/auth');
const att = require('../src/services/attendance');

const PORT = 3091;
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
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* JSON emas */ }
  return { status: res.status, json, text, headers: res.headers };
}

// Tarifga bog'liq: modul shu tarifda o'chiq bo'lsa, marshrut umuman yo'q
// (404) — bu ham to'g'ri (hatto qattiqroq) natija.
const { hasModule } = require('../src/config/edition');
function expectStatus(r, expected, module, label) {
  const want = (module && !hasModule(module)) ? 404 : expected;
  assert.strictEqual(r.status, want, `${label || ''} → ${r.status} (kutilgan ${want})`);
  return want === expected;
}

// Toshkent devor soatidagi vaqt → instant (testlar server TZ'iga bog'liq bo'lmasin)
const T = (date, hhmm) => att.zonedToUtc(date, hhmm);

async function runAttendanceTests() {
  console.log('\n==================================================');
  console.log('🕘 RUNNING ATTENDANCE (DAVOMAT) TESTS');
  console.log('==================================================\n');

  let passed = 0, failed = 0;
  async function test(name, fn) {
    try { await fn(); console.log(`  ✅ [PASS] ${name}`); passed++; }
    catch (e) { console.error(`  ❌ [FAIL] ${name}: ${e.message}`); failed++; }
  }

  // ── 1. Sof hisob (bazasiz, har qanday tarifda) ──
  const cfg = att.parseConfig(null);
  const MON = '2026-10-05', SUN = '2026-10-04';
  const afterMon = new Date('2026-10-06T12:00:00Z');

  await test('Toshkent vaqti: 09:00 = 04:00Z, server TZ dan qat\'i nazar', async () => {
    assert.strictEqual(T(MON, '09:00').toISOString(), '2026-10-05T04:00:00.000Z');
    assert.strictEqual(att.fmtTime(new Date('2026-10-05T04:07:00Z')), '09:07');
    assert.strictEqual(att.todayStr(new Date('2026-10-05T19:30:00Z')), '2026-10-06'); // UTC'da hali 5-kun
    assert.strictEqual(att.weekdayOf(MON), 1);
  });
  await test('Standart sozlama va qattiq tekshiruv', async () => {
    assert.deepStrictEqual(cfg, { workStart: '09:00', workEnd: '18:00', graceMinutes: 10, workDays: [1, 2, 3, 4, 5, 6], minHoursForFullDay: 4 });
    const bad = [
      { workStart: '9:00' }, { workStart: '25:00' }, { workEnd: '08:00' }, { graceMinutes: 121 },
      { graceMinutes: -1 }, { graceMinutes: 5.5 }, { workDays: [7] }, { workDays: [] }, { workDays: [1, 1] },
      { minHoursForFullDay: 30 }, { hack: 1 }
    ];
    for (const b of bad) assert.strictEqual(att.validateConfig({ ...cfg, ...b }).ok, false, JSON.stringify(b));
    assert.strictEqual(att.validateConfig({ ...cfg, workDays: [5, 1], graceMinutes: 0 }).ok, true);
    // Buzilgan JSON o'qishda standartga tushadi, yaroqli maydon saqlanadi
    assert.deepStrictEqual(att.parseConfig('{bad'), cfg);
    assert.strictEqual(att.parseConfig(JSON.stringify({ graceMinutes: 999, workStart: '08:30' })).workStart, '08:30');
  });
  await test('O\'z vaqtida (muhlat ichida) → present', async () => {
    const d = att.computeDay({ date: MON, config: cfg, now: afterMon, session: { firstLogin: T(MON, '09:10'), lastPing: T(MON, '18:00') } });
    assert.strictEqual(d.status, 'present');
    assert.strictEqual(d.source, 'auto');
    assert.strictEqual(d.lateMinutes, 0);
    assert.strictEqual(d.workedMinutes, 530);
    assert.strictEqual(d.short, false);
  });
  await test('Muhlatdan keyin → late, kechikish ish boshlanishidan sanaladi', async () => {
    const d = att.computeDay({ date: MON, config: cfg, now: afterMon, session: { firstLogin: T(MON, '09:11'), lastPing: T(MON, '11:00') } });
    assert.strictEqual(d.status, 'late');
    assert.strictEqual(d.lateMinutes, 11);
    assert.strictEqual(d.short, true); // 109 daq < 4 soat
    const g0 = att.computeDay({ date: MON, config: { ...cfg, graceMinutes: 0 }, now: afterMon, session: { firstLogin: T(MON, '09:01'), lastPing: T(MON, '18:00') } });
    assert.strictEqual(g0.status, 'late');
  });
  await test('Ma\'lumot yo\'q: o\'tgan ish kuni → absent, bugun muhlatgacha → null, keyin → absent', async () => {
    assert.strictEqual(att.computeDay({ date: MON, config: cfg, now: afterMon }).status, 'absent');
    assert.strictEqual(att.computeDay({ date: MON, config: cfg, now: T(MON, '09:05') }).status, null);
    assert.strictEqual(att.computeDay({ date: MON, config: cfg, now: T(MON, '09:11') }).status, 'absent');
    assert.strictEqual(att.computeDay({ date: '2026-10-07', config: cfg, now: afterMon }).status, null); // kelajak
    assert.strictEqual(att.computeDay({ date: MON, config: cfg, now: afterMon, since: '2026-10-06' }).status, null); // hali ishga olinmagan
  });
  await test('Dam kuni → dayoff; dam kunida ishlasa → present (kechikishsiz)', async () => {
    assert.strictEqual(att.computeDay({ date: SUN, config: cfg, now: afterMon }).status, 'dayoff');
    const w = att.computeDay({ date: SUN, config: cfg, now: afterMon, session: { firstLogin: T(SUN, '14:00'), lastPing: T(SUN, '16:00') } });
    assert.strictEqual(w.status, 'present');
    assert.strictEqual(w.lateMinutes, 0);
  });
  await test('Qo\'lda tuzatish avtomatik qiymatdan ustun', async () => {
    const session = { firstLogin: T(MON, '10:30'), lastPing: T(MON, '18:00') };
    const ex = att.computeDay({ date: MON, config: cfg, now: afterMon, session, record: { status: 'excused', note: 'shifokor' } });
    assert.strictEqual(ex.status, 'excused');
    assert.strictEqual(ex.source, 'manual');
    assert.strictEqual(ex.note, 'shifokor');
    assert.strictEqual(ex.workedMinutes, 0);
    const pr = att.computeDay({ date: MON, config: cfg, now: afterMon, session, record: { status: 'present', checkIn: T(MON, '09:00') } });
    assert.strictEqual(pr.status, 'present');
    assert.strictEqual(att.fmtTime(pr.checkIn), '09:00');
    assert.strictEqual(att.fmtTime(pr.checkOut), '18:00'); // vaqt kiritilmagan — sessiyadan
    const ab = att.computeDay({ date: SUN, config: cfg, now: afterMon, record: { status: 'absent' } });
    assert.strictEqual(ab.status, 'absent');
  });

  // ── 2. HTTP (haqiqiy server) ──
  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { name: 'ATT test ' + stamp, slug: 'att-test-' + stamp } });
  const tenantId = tenant.id;
  const other = await prisma.tenant.create({ data: { name: 'ATT other ' + stamp, slug: 'att-other-' + stamp } });
  const mk = (n, role, access, tid = tenantId) => prisma.user.create({ data: {
    tenantId: tid, role, email: `att-${n}-${stamp}@test.local`, fullName: `ATT ${n}`,
    password: 'x', isActive: true, allowedSections: access || null
  } });
  const admin = await mk('admin', 'admin');
  // A: faqat bo'lim — o'zini ko'radi, tuzata olmaydi
  const opA = await mk('a', 'operator', JSON.stringify({ sections: ['attendance'], actions: [] }));
  const opB = await mk('b', 'operator', JSON.stringify({ sections: ['attendance'], actions: [] }));
  // E: tuzatish ruxsati bor, lekin view_all yo'q — boshqalarni tuzata olmaydi
  const opE = await mk('e', 'operator', JSON.stringify({ sections: ['attendance'], actions: ['attendance.edit'] }));
  const stranger = await mk('x', 'operator', null, other.id);
  const userIds = [admin.id, opA.id, opB.id, opE.id, stranger.id];

  const today = att.todayStr();
  const yesterday = att.addDays(today, -1);
  await prisma.userSessionLog.create({ data: { tenantId, userId: opB.id, date: yesterday, firstLogin: T(yesterday, '09:40'), lastPing: T(yesterday, '17:00') } });
  await prisma.userSessionLog.create({ data: { tenantId, userId: opA.id, date: yesterday, firstLogin: T(yesterday, '08:55'), lastPing: T(yesterday, '18:05') } });

  const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
  const tA = sign(opA), tE = sign(opE), tAdmin = sign(admin);
  const month = today.slice(0, 7);

  let server;
  try {
    server = await startServer();

    if (!hasModule('attendance')) {
      await test('Modul tarifda yo\'q: barcha /api/attendance marshrutlari 404', async () => {
        const checks = [
          ['GET', '/api/attendance/config'], ['PATCH', '/api/attendance/config', { graceMinutes: 5 }],
          ['GET', `/api/attendance/day?date=${today}`], ['GET', `/api/attendance/month?month=${month}`],
          ['GET', `/api/attendance/me?month=${month}`], ['GET', `/api/attendance/export?month=${month}`],
          ['PUT', `/api/attendance/${opB.id}/${yesterday}`, { status: 'excused' }],
          ['DELETE', `/api/attendance/${opB.id}/${yesterday}`]
        ];
        for (const [m, u, b] of checks) {
          const r = await api(tAdmin, m, u, b);
          expectStatus(r, 200, 'attendance', `${m} ${u}`);
        }
      });
    } else {

      await test('/day: view_all\'siz operator faqat o\'zini ko\'radi', async () => {
        const r = await api(tA, 'GET', `/api/attendance/day?date=${yesterday}`);
        assert.strictEqual(r.status, 200, `status ${r.status}`);
        assert.strictEqual(r.json.scope, 'self');
        assert.deepStrictEqual(r.json.rows.map(x => x.userId), [opA.id]);
        assert.ok(!r.text.includes('ATT b'), 'B ko\'rindi');
        const adm = await api(tAdmin, 'GET', `/api/attendance/day?date=${yesterday}`);
        const ids = adm.json.rows.map(x => x.userId);
        for (const u of [admin.id, opA.id, opB.id, opE.id]) assert.ok(ids.includes(u), `admin ${u} ni ko'rmadi`);
        assert.ok(!ids.includes(stranger.id), 'boshqa tenant xodimi ko\'rindi');
        const b = adm.json.rows.find(x => x.userId === opB.id);
        // Kecha dam kuni bo'lmasa B 09:40 da kelgan — kechikkan
        if (att.isWorkDay(yesterday, att.parseConfig(null))) {
          assert.strictEqual(b.status, 'late');
          assert.strictEqual(b.lateMinutes, 40);
        }
        assert.strictEqual(b.checkInTime, '09:40');
        assert.strictEqual(b.source, 'auto');
      });
      await test('/day: noto\'g\'ri sana → 400', async () => {
        const r = await api(tAdmin, 'GET', '/api/attendance/day?date=2026-02-30');
        assert.strictEqual(r.status, 400);
      });
      await test('/month va /me: view_all\'siz operator faqat o\'zini ko\'radi', async () => {
        const r = await api(tA, 'GET', `/api/attendance/month?month=${month}`);
        assert.strictEqual(r.status, 200, `status ${r.status}`);
        assert.deepStrictEqual(r.json.rows.map(x => x.userId), [opA.id]);
        assert.strictEqual(r.json.rows[0].days.length, att.monthDays(month).length);
        assert.ok('totalLateMinutes' in r.json.rows[0].totals && 'workDays' in r.json.rows[0].totals);
        const me = await api(tA, 'GET', `/api/attendance/me?month=${month}`);
        assert.strictEqual(me.status, 200);
        assert.strictEqual(me.json.row.userId, opA.id);
        const bad = await api(tA, 'GET', '/api/attendance/month?month=2026-13');
        assert.strictEqual(bad.status, 400);
      });
      await test('PUT: attendance.edit\'siz operator → 403', async () => {
        const r = await api(tA, 'PUT', `/api/attendance/${opB.id}/${yesterday}`, { status: 'excused' });
        assert.strictEqual(r.status, 403, `status ${r.status}`);
        const d = await api(tA, 'DELETE', `/api/attendance/${opB.id}/${yesterday}`);
        assert.strictEqual(d.status, 403, `status ${d.status}`);
      });
      await test('PUT: edit bor, view_all yo\'q — boshqani ham, o\'zini ham tuzata olmaydi', async () => {
        const r1 = await api(tE, 'PUT', `/api/attendance/${opB.id}/${yesterday}`, { status: 'excused' });
        assert.strictEqual(r1.status, 403, `boshqa: ${r1.status}`);
        const r2 = await api(tE, 'PUT', `/api/attendance/${opE.id}/${yesterday}`, { status: 'excused' });
        assert.strictEqual(r2.status, 403, `o'zi: ${r2.status}`);
        assert.strictEqual(await prisma.attendanceRecord.count({ where: { tenantId } }), 0);
      });
      await test('PUT: boshqa tenant xodimi → 404', async () => {
        const r = await api(tAdmin, 'PUT', `/api/attendance/${stranger.id}/${yesterday}`, { status: 'excused' });
        assert.strictEqual(r.status, 404, `status ${r.status}`);
        const d = await api(tAdmin, 'DELETE', `/api/attendance/${stranger.id}/${yesterday}`);
        assert.strictEqual(d.status, 404);
        assert.strictEqual(await prisma.attendanceRecord.count({ where: { userId: stranger.id } }), 0);
      });
      await test('PUT: tekshiruv (holat, vaqt, kelajak sana)', async () => {
        const u = `/api/attendance/${opB.id}/`;
        const cases = [
          [yesterday, { status: 'hacked' }],
          [yesterday, { status: 'present', checkIn: '9:00' }],
          [yesterday, { status: 'present', checkIn: '18:00', checkOut: '09:00' }],
          [yesterday, { status: 'excused', note: { x: 1 } }],
          [att.addDays(today, 2), { status: 'present' }],
          [att.addDays(today, 31), { status: 'vacation' }],
          ['2026-02-30', { status: 'excused' }]
        ];
        for (const [date, body] of cases) {
          const r = await api(tAdmin, 'PUT', u + date, body);
          assert.strictEqual(r.status, 400, `${date} ${JSON.stringify(body)} → ${r.status}`);
        }
        const ok = await api(tAdmin, 'PUT', u + att.addDays(today, 10), { status: 'vacation', note: "Ta'til" });
        assert.strictEqual(ok.status, 200, `kelajak ta'til: ${ok.status}`);
      });
      await test('PUT/DELETE: admin tuzatadi — qo\'lda qiymat ustun, editedById yoziladi, o\'chirsa avtomatikka qaytadi', async () => {
        const r = await api(tAdmin, 'PUT', `/api/attendance/${opB.id}/${yesterday}`, { status: 'excused', note: '<b>shifokor</b>', checkIn: '09:00' });
        assert.strictEqual(r.status, 200, `status ${r.status} ${r.text}`);
        const rec = await prisma.attendanceRecord.findUnique({ where: { tenantId_userId_date: { tenantId, userId: opB.id, date: yesterday } } });
        assert.strictEqual(rec.editedById, admin.id);
        assert.strictEqual(rec.checkIn, null, 'sababli kunga vaqt saqlanmasligi kerak');
        const day = await api(tAdmin, 'GET', `/api/attendance/day?date=${yesterday}`);
        const b = day.json.rows.find(x => x.userId === opB.id);
        assert.strictEqual(b.status, 'excused');
        assert.strictEqual(b.source, 'manual');
        assert.strictEqual(b.note, '<b>shifokor</b>');
        const del = await api(tAdmin, 'DELETE', `/api/attendance/${opB.id}/${yesterday}`);
        assert.strictEqual(del.status, 200);
        const again = await api(tAdmin, 'DELETE', `/api/attendance/${opB.id}/${yesterday}`);
        assert.strictEqual(again.status, 404);
        const day2 = await api(tAdmin, 'GET', `/api/attendance/day?date=${yesterday}`);
        assert.strictEqual(day2.json.rows.find(x => x.userId === opB.id).source, 'auto');
      });
      await test('Sozlama: noto\'g\'ri vaqt rad etiladi, faqat admin yozadi', async () => {
        for (const b of [{ workStart: '25:00' }, { workStart: '9am' }, { workEnd: '08:00' }, { graceMinutes: 500 }, { workDays: [8] }, { evil: true }]) {
          const r = await api(tAdmin, 'PATCH', '/api/attendance/config', b);
          assert.strictEqual(r.status, 400, `${JSON.stringify(b)} → ${r.status}`);
        }
        const op = await api(tA, 'PATCH', '/api/attendance/config', { graceMinutes: 5 });
        assert.strictEqual(op.status, 403);
        const ok = await api(tAdmin, 'PATCH', '/api/attendance/config', { workStart: '08:30', graceMinutes: 5 });
        assert.strictEqual(ok.status, 200, `status ${ok.status}`);
        assert.strictEqual(ok.json.config.workStart, '08:30');
        assert.strictEqual(ok.json.config.workEnd, '18:00');
        const get = await api(tA, 'GET', '/api/attendance/config');
        assert.strictEqual(get.status, 200);
        assert.strictEqual(get.json.config.graceMinutes, 5);
        assert.strictEqual(get.json.can.viewAll, false);
        assert.strictEqual(get.json.can.edit, false);
      });
      await test('Excel: admin xlsx oladi, view_all\'siz operator 403', async () => {
        const res = await fetch(`${BASE}/api/attendance/export?month=${month}`, { headers: { Authorization: `Bearer ${tAdmin}` } });
        assert.strictEqual(res.status, 200, `status ${res.status}`);
        assert.ok((res.headers.get('content-type') || '').includes('spreadsheetml'), res.headers.get('content-type'));
        assert.ok(/attachment; filename="Davomat_\d{4}-\d{2}\.xlsx"/.test(res.headers.get('content-disposition') || ''));
        const buf = Buffer.from(await res.arrayBuffer());
        assert.strictEqual(buf.slice(0, 2).toString(), 'PK', 'xlsx (zip) emas');
        const op = await api(tA, 'GET', `/api/attendance/export?month=${month}`);
        assert.strictEqual(op.status, 403);
        const bad = await api(tAdmin, 'GET', '/api/attendance/export?month=x"y');
        assert.strictEqual(bad.status, 400);
      });
    }
  } finally {
    if (server) server.kill();
    await prisma.attendanceRecord.deleteMany({ where: { tenantId: { in: [tenantId, other.id] } } }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: { tenantId: { in: [tenantId, other.id] } } }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { tenantId: { in: [tenantId, other.id] } } }).catch(() => {});
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, other.id] } } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) throw new Error(`${failed} ta davomat testi yiqildi`);
}

module.exports = runAttendanceTests;

if (require.main === module) {
  runAttendanceTests().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
