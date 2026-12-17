/**
 * ROL BO'YICHA QA REGRESSIYASI (operator / menejer / rahbar sifatida
 * tizimni ishlatib topilgan xatolar):
 *
 *  • yangi operator (ruxsati hali saqlanmagan) kundalik savdo ishini qila oladi
 *    — ilgari lid/mijoz qo'shish, bosqich o'zgartirish 403 edi;
 *  • mijozlar ro'yxati va global qidiruv kartochka bilan bir xil egalik
 *    qoidasiga bo'ysunadi — operator boshqa xodim mijozining ismi/telefonini
 *    ko'rmaydi;
 *  • Ombor bo'limi yopiq operator sdelka formasi uchun faqat qoldiqni ko'radi
 *    (/availability, /stock-for-product), ombor jurnali esa yopiq qoladi;
 *  • noto'g'ri ID 500 emas, 400/404;
 *  • Tahlil (kpis): operator ochiq sdelkalar soni va mijozlar soni — to'g'ri.
 */
require('dotenv').config();
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/database');
const { passwordVersion, parseAccess, hasPermission } = require('../src/middleware/auth');

const PORT = 3111;
const BASE = `http://127.0.0.1:${PORT}`;
const ALL = prisma.ALL_PERIODS;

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

module.exports = async function runRoleQaTests() {
  console.log('\n' + '='.repeat(50));
  console.log('🧑‍💼 ROL BO\'YICHA QA REGRESSIYASI (operator / menejer / rahbar)');
  console.log('='.repeat(50) + '\n');
  let passed = 0, failed = 0;
  const test = async (name, fn) => {
    try { await fn(); console.log('  ✅ [PASS] ' + name); passed++; }
    catch (e) { console.log('  ❌ [FAIL] ' + name + ' — ' + e.message); failed++; }
  };

  await test('1. Ruxsati saqlanmagan operator — kundalik savdo amallari ochiq, xavfli amallar yopiq', async () => {
    const op = { id: 1, role: 'operator', allowedSections: null };
    for (const k of ['deals.create', 'deals.edit', 'deals.change_stage', 'clients.create', 'clients.edit', 'tasks.create', 'tasks.edit']) {
      assert.ok(hasPermission(op, k), k + ' ochiq bo\'lishi kerak');
    }
    for (const k of ['deals.delete', 'deals.export', 'deals.view_all', 'clients.delete', 'clients.debt', 'warehouse.fill']) {
      assert.ok(!hasPermission(op, k), k + ' yopiq bo\'lishi kerak');
    }
    // Rahbar bir marta saqlagan ruxsat — aynan o'sha (standart ro'yxat emas)
    const saved = { id: 2, role: 'operator', allowedSections: JSON.stringify({ sections: [], actions: ['deals.create'] }) };
    assert.deepStrictEqual(parseAccess(saved).actions, ['deals.create']);
    assert.ok(!hasPermission(saved, 'deals.edit'));
  });

  const stamp = Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const tenant = await prisma.tenant.create({ data: { name: 'Rol QA ' + stamp, slug: 'rol-qa-' + stamp, plan: 'premium' } });
  const tenantId = tenant.id;
  let server;
  try {
    const mk = (n, role) => prisma.user.create({ data: { tenantId, role, email: `rolqa-${n}-${stamp}@test.local`, fullName: n, password: 'x', isActive: true } });
    const admin = await mk('rahbar', 'admin');
    const mgr = await mk('menejer', 'manager');
    const op = await mk('operator', 'operator');
    const pl = await prisma.pipeline.create({ data: { tenantId, name: 'Asosiy', isDefault: true } });
    const stage = await prisma.pipelineStage.create({ data: { tenantId, pipelineId: pl.id, name: 'Yangi', order: 0, isDefault: true } });
    const cMgr = await prisma.client.create({ data: { tenantId, name: 'Menejer mijozi', phone: '+998901110001', ownerId: mgr.id } });
    const cOp = await prisma.client.create({ data: { tenantId, name: 'Operator mijozi', phone: '+998901110002', ownerId: op.id } });
    await prisma.deal.create({ data: { tenantId, productName: 'Begona', amount: 100, clientId: cMgr.id, managerId: mgr.id, ownerId: mgr.id, stageId: stage.id, pipelineId: pl.id } });
    await prisma.deal.create({ data: { tenantId, productName: 'Oʻziniki', amount: 100, clientId: cOp.id, managerId: op.id, ownerId: op.id, stageId: stage.id, pipelineId: pl.id } });
    await prisma.warehouse.create({ data: { tenantId, name: 'Markaziy', order: 0 } });
    await prisma.warehouseStock.create({ data: { tenantId, warehouse: 'Markaziy', productName: 'Muzlatkich', color: 'oddiy', stock: 7 } });

    server = await startServer();
    const sign = (u) => jwt.sign({ id: u.id, pv: passwordVersion(u.password) }, process.env.JWT_SECRET, { expiresIn: '10m' });
    const call = async (u, method, url, body) => {
      const r = await fetch(BASE + url, { method, headers: { Authorization: `Bearer ${sign(u)}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch (_) { /* bo'sh javob */ }
      return { s: r.status, j };
    };

    await test('2. Yangi operator mijoz qo\'sha oladi (ilgari 403)', async () => {
      const r = await call(op, 'POST', '/api/clients', { name: 'Yangi mijoz', phone: '+998901110003' });
      assert.ok(r.s === 200 || r.s === 201, 'status ' + r.s);
    });

    await test('3. Mijozlar ro\'yxati: operator boshqa xodim mijozini ko\'rmaydi, rahbar hammasini ko\'radi', async () => {
      const o = await call(op, 'GET', '/api/clients');
      const names = o.j.map(c => c.name);
      assert.ok(names.includes('Operator mijozi'));
      assert.ok(!names.includes('Menejer mijozi'), 'begona mijoz ro\'yxatda: ' + names.join(', '));
      const a = await call(admin, 'GET', '/api/clients');
      assert.ok(a.j.some(c => c.name === 'Menejer mijozi') && a.j.some(c => c.name === 'Operator mijozi'));
    });

    await test('4. Global qidiruv ham shu qoidada (telefon bo\'yicha begona mijoz chiqmaydi)', async () => {
      const o = await call(op, 'GET', '/api/search?q=' + encodeURIComponent('901110001'));
      assert.strictEqual(o.s, 200);
      assert.ok(!(o.j.clients || []).some(c => c.name === 'Menejer mijozi'));
      const a = await call(admin, 'GET', '/api/search?q=' + encodeURIComponent('901110001'));
      assert.ok((a.j.clients || []).some(c => c.name === 'Menejer mijozi'));
    });

    await test('5. Ombor yopiq operator: qoldiq ochiq, jurnal yopiq', async () => {
      assert.strictEqual((await call(op, 'GET', '/api/warehouse')).s, 403);
      const av = await call(op, 'GET', '/api/warehouse/availability');
      assert.strictEqual(av.s, 200);
      assert.ok(av.j.warehouses.includes('Markaziy'));
      const it = av.j.inventory.find(i => i.productName === 'Muzlatkich');
      assert.ok(it && it.total === 7 && it.warehouses.Markaziy === 7);
      assert.ok(!('logs' in av.j) && !('price' in it), 'jurnal/narx qaytmasligi kerak');
      const sp = await call(op, 'GET', '/api/warehouse/stock-for-product?productName=Muzlatkich&warehouse=Markaziy');
      assert.strictEqual(sp.s, 200);
      assert.strictEqual(sp.j.variants.reduce((s, v) => s + v.stock, 0), 7);
      assert.strictEqual((await call(op, 'POST', '/api/warehouse/fill', { productName: 'Muzlatkich', warehouse: 'Markaziy', quantity: 1 })).s, 403);
    });

    await test('6. Noto\'g\'ri ID — 500 emas', async () => {
      const r = await call(admin, 'GET', '/api/deals/abc');
      assert.ok(r.s === 400 || r.s === 404, 'status ' + r.s);
    });

    await test('7. Tahlil: operator faqat o\'z ochiq sdelkalarini, mijozlar soni haqiqiy', async () => {
      const o = await call(op, 'GET', '/api/dashboard/kpis?filter=all');
      assert.strictEqual(o.s, 200);
      assert.strictEqual(o.j.openDealsCount, 1, 'operator ochiq sdelkalari: ' + o.j.openDealsCount);
      const a = await call(admin, 'GET', '/api/dashboard/kpis?filter=all');
      assert.strictEqual(a.j.openDealsCount, 2);
      assert.ok(a.j.totalContacts >= 3, 'mijozlar soni: ' + a.j.totalContacts);
    });
  } finally {
    if (server) server.kill();
    const w = { tenantId };
    await prisma.activityLog.deleteMany({ where: w }).catch(() => {});
    await prisma.deal.deleteMany({ where: { ...w, ...ALL } }).catch(() => {});
    await prisma.client.deleteMany({ where: w }).catch(() => {});
    await prisma.warehouseStock.deleteMany({ where: w }).catch(() => {});
    await prisma.warehouse.deleteMany({ where: w }).catch(() => {});
    await prisma.pipelineStage.deleteMany({ where: w }).catch(() => {});
    await prisma.pipeline.deleteMany({ where: w }).catch(() => {});
    await prisma.companySettings.deleteMany({ where: w }).catch(() => {});
    const userIds = (await prisma.user.findMany({ where: w, select: { id: true } }).catch(() => [])).map(u => u.id);
    await prisma.auditLogRaw.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userActivityLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: w }).catch(() => {});
    await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed) throw new Error(failed + ' ta rol QA testi yiqildi');
};

if (require.main === module) {
  module.exports().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
