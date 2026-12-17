// QUVUR: ombor qoldig'i, xomashyo kirimi, retsept (BOM), ishlab chiqarish. Tannarx usuli: o'rtacha vaznli.
const prisma = require('../../config/database');
const { logAudit } = require('../../middleware/auditLog');
const { round2, round3, PipeError, num, optNum, str, day, asDate } = require('./util');
const { checkLowStock } = require('./notify');

const audit = (actor, action, entity, id, details) =>
  logAudit(`${entity}.${action}`, JSON.stringify({ id, ...(details || {}) }), actor && actor.id, actor && (actor.email || actor.name)).catch(() => {});

// ---- Qoldiq harakati (faqat tranzaksiya ichida; qator qulflanadi) ---------------
async function applyMove(tx, tenantId, productId, qty, type, { unitCost = 0, refType, refId, note } = {}) {
  await tx.$queryRaw`SELECT id FROM "PipeProduct" WHERE id = ${productId} AND "tenantId" = ${tenantId} FOR UPDATE`;
  const p = await tx.pipeProduct.findFirst({ where: { id: productId, tenantId } });
  if (!p) throw new PipeError('Mahsulot topilmadi', 404);
  const next = round3(p.stock + qty);
  if (next < -1e-9) throw new PipeError(`"${p.name}" qoldig'i yetarli emas (bor: ${p.stock} ${p.unit}, kerak: ${Math.abs(qty)})`, 409);
  await tx.pipeProduct.update({ where: { id: productId }, data: { stock: next } });
  await tx.pipeStockMove.create({ data: { tenantId, productId, type, qty, unitCost, refType: refType || null, refId: refId || null, note: note || null } });
  return p; // harakatdan OLDINGI holat (avgCost shu paytdagi tannarx)
}

function weightedAvg(oldQty, oldAvg, addQty, addCost) {
  const base = Math.max(oldQty, 0);
  const total = base + addQty;
  return total <= 0 ? addCost : round2((base * oldAvg + addQty * addCost) / total);
}

const TX = { timeout: 30000, maxWait: 10000 };

// ---- Mahsulot (quvur turi / xomashyo) --------------------------------------------
async function saveProduct(actor, tenantId, data, id) {
  const kind = data.kind === 'RAW' ? 'RAW' : 'FINISHED';
  const payload = {
    name: str(data.name, 'Nomi').replace(/\s+/g, ' '),
    unit: str(data.unit, 'Birlik', { required: false }) || (kind === 'RAW' ? 'kg' : 'metr'),
    diameterMm: kind === 'FINISHED' ? optNum(data.diameterMm, 'Diametr', { min: 0 }) : null,
    wallMm: kind === 'FINISHED' ? optNum(data.wallMm, 'Devor qalinligi', { min: 0 }) : null,
    pressureClass: kind === 'FINISHED' ? str(data.pressureClass, 'Bosim klassi', { required: false }) : null,
    retailPrice: kind === 'FINISHED' ? (optNum(data.retailPrice, 'Chakana narx', { min: 0 }) ?? 0) : 0,
    dealerPrice: kind === 'FINISHED' ? optNum(data.dealerPrice, 'Diler narx', { min: 0 }) : null,
    minStock: optNum(data.minStock, 'Minimal qoldiq', { min: 0 }) ?? 0,
  };
  const dup = await prisma.pipeProduct.findFirst({ where: { tenantId, deletedAt: null, name: { equals: payload.name, mode: 'insensitive' }, ...(id ? { NOT: { id } } : {}) } });
  if (dup) throw new PipeError('Bunday nomli mahsulot allaqachon mavjud');
  let row;
  if (id) {
    const old = await prisma.pipeProduct.findFirst({ where: { id, tenantId, deletedAt: null } });
    if (!old) throw new PipeError('Mahsulot topilmadi', 404);
    if (old.kind !== kind) throw new PipeError("Mahsulot turini o'zgartirib bo'lmaydi");
    row = await prisma.pipeProduct.update({ where: { id }, data: payload });
  } else {
    row = await prisma.pipeProduct.create({ data: { ...payload, tenantId, kind } });
  }
  await audit(actor, id ? 'update' : 'create', 'PipeProduct', row.id, { name: payload.name });
  return row;
}

async function deleteProduct(actor, tenantId, id) {
  const p = await prisma.pipeProduct.findFirst({ where: { id, tenantId, deletedAt: null } });
  if (!p) throw new PipeError('Mahsulot topilmadi', 404);
  if (p.stock > 0) throw new PipeError("Qoldig'i bor mahsulotni o'chirib bo'lmaydi");
  await prisma.pipeProduct.update({ where: { id }, data: { deletedAt: new Date() } });
  await audit(actor, 'delete', 'PipeProduct', id, { name: p.name });
}

// ---- Retsept (BOM) ---------------------------------------------------------------
async function getRecipe(tenantId, productId) {
  return prisma.pipeRecipe.findFirst({ where: { tenantId, productId }, include: { lines: { include: { raw: true }, orderBy: { id: 'asc' } } } });
}

async function saveRecipe(actor, tenantId, productId, lines) {
  const p = await prisma.pipeProduct.findFirst({ where: { id: productId, tenantId, kind: 'FINISHED', deletedAt: null } });
  if (!p) throw new PipeError('Tayyor mahsulot topilmadi', 404);
  if (!Array.isArray(lines) || !lines.length) throw new PipeError("Retseptda kamida bitta xomashyo bo'lishi kerak");
  const clean = [];
  const seen = new Set();
  for (const l of lines) {
    const rawId = Number(l.rawId);
    const raw = await prisma.pipeProduct.findFirst({ where: { id: rawId, tenantId, kind: 'RAW', deletedAt: null } });
    if (!raw) throw new PipeError(`Xomashyo topilmadi (id ${l.rawId})`);
    if (seen.has(rawId)) throw new PipeError(`"${raw.name}" retseptda ikki marta`);
    seen.add(rawId);
    clean.push({ rawId, qtyPerUnit: num(l.qtyPerUnit, `"${raw.name}" miqdori`, { min: 0, allowZero: false }) });
  }
  const recipe = await prisma.$transaction(async (tx) => {
    const r = await tx.pipeRecipe.upsert({ where: { productId }, update: {}, create: { tenantId, productId } });
    await tx.pipeRecipeLine.deleteMany({ where: { recipeId: r.id } });
    await tx.pipeRecipeLine.createMany({ data: clean.map((c) => ({ ...c, recipeId: r.id })) });
    return r;
  }, TX);
  await audit(actor, 'update', 'PipeRecipe', recipe.id, { productId, lines: clean });
  return getRecipe(tenantId, productId);
}

// ---- Xomashyo kirimi -------------------------------------------------------------
async function receiveRaw(actor, tenantId, data) {
  const productId = Number(data.productId);
  const qty = num(data.qty, 'Miqdor', { min: 0, allowZero: false });
  const unitPrice = num(data.unitPrice, 'Narx', { min: 0 });
  const when = day(data.date);
  const note = str(data.note, 'Izoh', { required: false });
  const receipt = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PipeProduct" WHERE id = ${productId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const p = await tx.pipeProduct.findFirst({ where: { id: productId, tenantId, kind: 'RAW', deletedAt: null } });
    if (!p) throw new PipeError('Xomashyo topilmadi', 404);
    let supplierId = data.supplierId ? Number(data.supplierId) : null;
    if (!supplierId && data.supplierName) {
      const name = str(data.supplierName, "Ta'minotchi");
      const ex = await tx.pipeSupplier.findFirst({ where: { tenantId, deletedAt: null, name: { equals: name, mode: 'insensitive' } } });
      supplierId = (ex || (await tx.pipeSupplier.create({ data: { tenantId, name } }))).id;
    }
    const avg = weightedAvg(p.stock, p.avgCost, qty, unitPrice);
    const r = await tx.pipeReceipt.create({ data: { tenantId, supplierId, productId, qty, unitPrice, total: round2(qty * unitPrice), receiptDate: asDate(when), note, createdBy: actor && (actor.fullName || actor.email) } });
    await applyMove(tx, tenantId, productId, qty, 'RECEIPT', { unitCost: unitPrice, refType: 'PipeReceipt', refId: r.id });
    await tx.pipeProduct.update({ where: { id: productId }, data: { avgCost: avg } });
    return r;
  }, TX);
  await audit(actor, 'create', 'PipeReceipt', receipt.id, { productId, qty, unitPrice });
  await checkLowStock(tenantId, [productId]);
  return receipt;
}

async function deleteReceipt(actor, tenantId, id) {
  await prisma.$transaction(async (tx) => {
    const r = await tx.pipeReceipt.findFirst({ where: { id, tenantId, deletedAt: null } });
    if (!r) throw new PipeError('Kirim topilmadi', 404);
    await applyMove(tx, tenantId, r.productId, -r.qty, 'ADJUST', { refType: 'PipeReceipt', refId: id, note: 'Kirim bekor qilindi' });
    await tx.pipeReceipt.update({ where: { id }, data: { deletedAt: new Date() } });
  }, TX);
  await audit(actor, 'delete', 'PipeReceipt', id);
}

// ---- Ishlab chiqarish hujjati ------------------------------------------------------
// "N metr X-quvur ishlab chiqarildi": retsept bo'yicha xomashyo chiqadi, tayyor mahsulot kiradi, partiya tannarxi saqlanadi.
async function produce(actor, tenantId, data) {
  const productId = Number(data.productId);
  const qty = num(data.qty, 'Miqdor', { min: 0, allowZero: false });
  const scrap = optNum(data.scrapPercent, 'Brak foizi', { min: 0 }) ?? 0;
  if (scrap >= 100) throw new PipeError("Brak foizi 100 dan kichik bo'lishi kerak");
  const extra = optNum(data.extraCost, "Qo'shimcha xarajat", { min: 0 }) ?? 0;
  const when = day(data.date);
  const note = str(data.note, 'Izoh', { required: false });

  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PipeProduct" WHERE id = ${productId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const fin = await tx.pipeProduct.findFirst({ where: { id: productId, tenantId, kind: 'FINISHED', deletedAt: null } });
    if (!fin) throw new PipeError('Tayyor mahsulot topilmadi', 404);
    const recipe = await tx.pipeRecipe.findFirst({ where: { productId, tenantId }, include: { lines: { orderBy: { id: 'asc' } } } });
    if (!recipe || !recipe.lines.length) throw new PipeError(`"${fin.name}" uchun retsept kiritilmagan`);
    const order = await tx.pipeProductionOrder.create({ data: { tenantId, productId, qty, scrapPercent: scrap, extraCost: extra, prodDate: asDate(when), note, createdBy: actor && (actor.fullName || actor.email) } });
    let rawCost = 0;
    const touched = [];
    for (const l of recipe.lines) {
      const need = round3(l.qtyPerUnit * qty * (1 + scrap / 100));
      const raw = await applyMove(tx, tenantId, l.rawId, -need, 'PROD_OUT', { refType: 'PipeProductionOrder', refId: order.id });
      rawCost += need * raw.avgCost;
      touched.push(l.rawId);
      await tx.pipeProductionItem.create({ data: { orderId: order.id, rawId: l.rawId, qty: need, unitCost: raw.avgCost } });
    }
    rawCost = round2(rawCost);
    const totalCost = round2(rawCost + extra);
    const unitCost = round2(totalCost / qty);
    const avg = weightedAvg(fin.stock, fin.avgCost, qty, unitCost);
    await applyMove(tx, tenantId, productId, qty, 'PROD_IN', { unitCost, refType: 'PipeProductionOrder', refId: order.id });
    await tx.pipeProduct.update({ where: { id: productId }, data: { avgCost: avg } });
    const done = await tx.pipeProductionOrder.update({ where: { id: order.id }, data: { rawCost, totalCost, unitCost } });
    return { order: done, touched };
  }, TX);
  await audit(actor, 'create', 'PipeProductionOrder', out.order.id, { productId, qty, scrap, unitCost: out.order.unitCost });
  await checkLowStock(tenantId, out.touched);
  return out.order;
}

async function deleteOrder(actor, tenantId, id) {
  await prisma.$transaction(async (tx) => {
    const o = await tx.pipeProductionOrder.findFirst({ where: { id, tenantId, deletedAt: null }, include: { items: true } });
    if (!o) throw new PipeError('Ishlab chiqarish hujjati topilmadi', 404);
    await applyMove(tx, tenantId, o.productId, -o.qty, 'ADJUST', { refType: 'PipeProductionOrder', refId: id, note: 'Hujjat bekor qilindi' });
    for (const it of o.items) {
      const raw = await tx.pipeProduct.findFirst({ where: { id: it.rawId, tenantId } });
      const avg = weightedAvg(raw.stock, raw.avgCost, it.qty, it.unitCost);
      await applyMove(tx, tenantId, it.rawId, it.qty, 'ADJUST', { unitCost: it.unitCost, refType: 'PipeProductionOrder', refId: id, note: 'Hujjat bekor qilindi' });
      await tx.pipeProduct.update({ where: { id: it.rawId }, data: { avgCost: avg } });
    }
    await tx.pipeProductionOrder.update({ where: { id }, data: { deletedAt: new Date() } });
  }, TX);
  await audit(actor, 'delete', 'PipeProductionOrder', id);
}

// Qoldiqni qo'lda to'g'rilash / boshlang'ich qoldiq (Excel import ham shuni ishlatadi)
async function adjustStock(actor, tenantId, productId, newQty, unitCost, note) {
  const target = num(newQty, 'Qoldiq', { min: 0 });
  const cost = unitCost === undefined || unitCost === null || unitCost === '' ? null : num(unitCost, 'Tannarx', { min: 0 });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PipeProduct" WHERE id = ${productId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const p = await tx.pipeProduct.findFirst({ where: { id: productId, tenantId, deletedAt: null } });
    if (!p) throw new PipeError('Mahsulot topilmadi', 404);
    const diff = round3(target - p.stock);
    if (diff !== 0) await applyMove(tx, tenantId, productId, diff, 'ADJUST', { unitCost: cost ?? p.avgCost, note: note || "Qoldiq to'g'rilandi" });
    if (cost !== null) await tx.pipeProduct.update({ where: { id: productId }, data: { avgCost: round2(cost) } });
  }, TX);
  await audit(actor, 'adjust', 'PipeProduct', productId, { target, unitCost: cost });
  await checkLowStock(tenantId, [productId]);
}

module.exports = { applyMove, weightedAvg, saveProduct, deleteProduct, getRecipe, saveRecipe, receiveRaw, deleteReceipt, produce, deleteOrder, adjustStock };
