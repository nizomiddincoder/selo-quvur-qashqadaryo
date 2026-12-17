/**
 * INVENTARIZATSIYA (sanoq) — MoySklad'dagi "Инвентаризация"ning soddasi.
 * ═══════════════════════════════════════════════════════════════
 *  1. create  — ombor tanlanadi; hujjat shu ombordagi BARCHA qatorlar
 *               (mahsulot × variant) bilan ochiladi: "hisobda" = joriy
 *               qoldiq, "haqiqiy" = bo'sh (hali sanalmagan).
 *  2. save    — xodim sanagan sonlarni yozadi (qoralama; bir necha
 *               marta saqlash mumkin; yangi topilgan tovar qatori ham).
 *  3. apply   — farq zaxiraga yoziladi: sanalgan har qator uchun qoldiq
 *               = haqiqiy (QO'LLASH PAYTIDAGI qoldiq bilan solishtiriladi —
 *               sanoq davomida sotuv bo'lsa, u ham hisobga olinadi),
 *               tarixga action='inventory'. Sanalmagan qatorlar o'zgarmaydi.
 *               Bitta tranzaksiya: yarim qo'llangan hujjat bo'lmaydi.
 *  4. qo'llangan hujjat o'zgarmaydi (tarix uchun qoladi).
 * Variant rejimi (rang/o'lcham/model yoki variantsiz) — warehouseConfig.
 */
const prisma = require('../config/database');
const whConfig = require('../config/warehouseConfig');
const { getConfig } = require('./warehouseVariants');

class CountError extends Error { constructor(m, status) { super(m); this.status = status || 400; } }

const MAX_ITEMS = 5000;
const cleanName = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n || 200) : '');
const toQty = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10000000 || Math.floor(n) !== n) return undefined; // noto'g'ri
  return n;
};

function totals(items) {
  let shortage = 0, surplus = 0, counted = 0;
  items.forEach(it => {
    if (it.actual === null || it.actual === undefined) return;
    counted++;
    const d = it.actual - (Number(it.expected) || 0);
    if (d < 0) shortage += -d; else surplus += d;
  });
  return { shortage, surplus, counted };
}

async function create({ tenantId, warehouse, notes, user }) {
  const wh = cleanName(warehouse, 100);
  if (!wh) throw new CountError('Omborni tanlang');
  const exists = await prisma.warehouse.findFirst({ where: { tenantId, name: wh }, select: { id: true } });
  if (!exists) throw new CountError('Bunday ombor yo\'q', 404);
  const draft = await prisma.stockCount.findFirst({ where: { tenantId, warehouse: wh, status: 'draft' }, select: { id: true } });
  if (draft) throw new CountError(`"${wh}" uchun ochiq inventarizatsiya bor (#${draft.id}) — avval uni yakunlang yoki o'chiring`, 409);

  const cfg = await getConfig(tenantId);
  const rows = await prisma.warehouseStock.findMany({ where: { tenantId, warehouse: wh }, orderBy: [{ productName: 'asc' }, { color: 'asc' }] });
  const map = {};
  rows.forEach(r => {
    const color = whConfig.variantOf(cfg, r.color);
    const k = r.productName + '\u0000' + color;
    if (!map[k]) map[k] = { productName: r.productName, color, expected: 0, actual: null };
    map[k].expected += Number(r.stock) || 0;
  });
  // Katalogda bor, lekin bu omborda hali qatori yo'q mahsulotlar ham varaqqa
  // tushadi (hisobda 0) — tokchada topilsa, shu yerda yoziladi
  const catalog = await prisma.productCatalog.findMany({ where: { tenantId }, select: { name: true } });
  const known = new Set(Object.values(map).map(it => it.productName));
  catalog.forEach(p => { if (p.name && !known.has(p.name)) map[p.name + '\u0000oddiy'] = { productName: p.name, color: 'oddiy', expected: 0, actual: null }; });
  // Variantli mahsulotda qoldig'i 0 bo'lgan 'oddiy' qator — fantom, sanoqqa kirmaydi
  const items = Object.values(map).filter(it => !(it.color === 'oddiy' && it.expected === 0 &&
    Object.values(map).some(o => o.productName === it.productName && o.color !== 'oddiy')))
    .sort((a, b) => a.productName.localeCompare(b.productName) || String(a.color).localeCompare(String(b.color)));
  return prisma.stockCount.create({
    data: { tenantId, warehouse: wh, notes: cleanName(notes, 500) || null, items, createdById: user && user.id || null, createdByName: user && (user.fullName || user.email) || null }
  });
}

async function get(tenantId, id) {
  const c = await prisma.stockCount.findFirst({ where: { id: Number(id), tenantId } });
  if (!c) throw new CountError('Inventarizatsiya topilmadi', 404);
  return c;
}

async function list(tenantId) {
  const rows = await prisma.stockCount.findMany({ where: { tenantId }, orderBy: { id: 'desc' }, take: 100 });
  return rows.map(r => {
    const items = Array.isArray(r.items) ? r.items : [];
    const t = totals(items);
    return { id: r.id, warehouse: r.warehouse, status: r.status, notes: r.notes, createdAt: r.createdAt, createdByName: r.createdByName,
      appliedAt: r.appliedAt, appliedByName: r.appliedByName, itemCount: items.length, counted: t.counted,
      shortage: r.status === 'applied' ? r.shortage : t.shortage, surplus: r.status === 'applied' ? r.surplus : t.surplus };
  });
}

/** Qoralamani saqlash: items to'liq ro'yxati (qo'shilgan qatorlar bilan). */
async function save({ tenantId, id, items, notes }) {
  const c = await get(tenantId, id);
  if (c.status !== 'draft') throw new CountError('Qo\'llangan inventarizatsiyani o\'zgartirib bo\'lmaydi', 409);
  if (!Array.isArray(items)) throw new CountError('Qatorlar noto\'g\'ri');
  if (items.length > MAX_ITEMS) throw new CountError('Juda ko\'p qator');
  const cfg = await getConfig(tenantId);
  const prev = {};
  (Array.isArray(c.items) ? c.items : []).forEach(it => { prev[it.productName + '\u0000' + it.color] = it; });
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const productName = cleanName(raw && raw.productName, 200);
    if (!productName) continue;
    const color = whConfig.variantOf(cfg, raw.color);
    const k = productName + '\u0000' + color;
    if (seen.has(k)) continue;
    seen.add(k);
    const actual = toQty(raw.actual);
    if (actual === undefined) throw new CountError(`"${productName}" uchun son noto'g'ri — 0 yoki musbat butun son yozing`);
    // "Hisobda" — mijoz yuborganidan emas, hujjat ochilgandagi qiymatdan (yangi qator — 0)
    const expected = prev[k] ? Number(prev[k].expected) || 0 : 0;
    out.push({ productName, color, expected, actual, ...(prev[k] ? {} : { added: true }) });
  }
  const t = totals(out);
  return prisma.stockCount.update({
    where: { id: c.id },
    data: { items: out, shortage: t.shortage, surplus: t.surplus, ...(notes !== undefined ? { notes: cleanName(notes, 500) || null } : {}) }
  });
}

/** Qo'llash — farqlar zaxiraga yoziladi. */
async function apply({ tenantId, id, user }) {
  const userName = user && (user.fullName || user.email) || null;
  return prisma.$transaction(async (tx) => {
    const c = await tx.stockCount.findFirst({ where: { id: Number(id), tenantId } });
    if (!c) throw new CountError('Inventarizatsiya topilmadi', 404);
    // Ikki marta qo'llanmasin — holat sharti bilan qulf
    const lock = await tx.stockCount.updateMany({ where: { id: c.id, tenantId, status: 'draft' }, data: { status: 'applying' } });
    if (!lock.count) throw new CountError('Bu inventarizatsiya allaqachon qo\'llangan', 409);

    const items = Array.isArray(c.items) ? c.items : [];
    let shortage = 0, surplus = 0, changed = 0;
    const result = [];
    for (const it of items) {
      if (it.actual === null || it.actual === undefined) { result.push(it); continue; }
      const key = { tenantId_warehouse_productName_color: { tenantId, warehouse: c.warehouse, productName: it.productName, color: it.color } };
      const row = await tx.warehouseStock.findUnique({ where: key, select: { stock: true } });
      const before = row ? row.stock : 0;
      const diff = it.actual - before;
      if (diff < 0) shortage += -diff; else surplus += diff;
      result.push({ ...it, before });
      if (diff === 0 && row) continue;
      await tx.warehouseStock.upsert({ where: key, update: { stock: it.actual }, create: { tenantId, warehouse: c.warehouse, productName: it.productName, color: it.color, stock: it.actual } });
      if (diff !== 0) {
        changed++;
        await tx.warehouseLog.create({
          data: { tenantId, warehouse: c.warehouse, productName: it.productName, color: it.color, changeQty: diff, action: 'inventory', userName,
            notes: `Inventarizatsiya #${c.id}: hisobda ${before}, sanaldi ${it.actual}` }
        });
      }
    }
    const done = await tx.stockCount.update({
      where: { id: c.id },
      data: { status: 'applied', items: result, shortage, surplus, appliedAt: new Date(), appliedByName: userName }
    });
    return { count: done, changed };
  }, { timeout: 60000 });
}

async function remove(tenantId, id) {
  const c = await get(tenantId, id);
  if (c.status !== 'draft') throw new CountError('Qo\'llangan inventarizatsiyani o\'chirib bo\'lmaydi — u tarix uchun saqlanadi', 409);
  await prisma.stockCount.delete({ where: { id: c.id } });
}

module.exports = { create, get, list, save, apply, remove, totals, CountError };
