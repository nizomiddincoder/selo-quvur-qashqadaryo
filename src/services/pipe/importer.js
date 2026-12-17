// QUVUR: Excel import (xomashyo, quvur turlari, klientlar boshlang'ich qarzi bilan, ombor qoldig'i).
// Qoida: birorta qatorda xato bo'lsa, hech narsa import qilinmaydi — xato qator raqami bilan qaytariladi.
const XLSX = require('xlsx');
const prisma = require('../../config/database');
const { logAudit } = require('../../middleware/auditLog');
const production = require('./production');
const { PipeError, num, optNum, str, day, normPhone } = require('./util');

const KINDS = {
  raw: { title: 'Xomashyolar', columns: ['Nomi', 'Birlik', 'Minimal qoldiq'], example: ['Polietilen granula PE100', 'kg', 500] },
  products: {
    title: 'Tayyor mahsulotlar (quvurlar)',
    columns: ['Nomi', 'Birlik', 'Diametr (mm)', 'Devor qalinligi (mm)', 'Bosim klassi', 'Chakana narx', 'Diler narx', 'Minimal qoldiq'],
    example: ['PE100 quvur 110mm', 'metr', 110, 6.6, 'PN10', 38000, 33000, 200],
  },
  customers: {
    title: 'Klientlar',
    columns: ['Ismi', 'Telefon', 'Turi (Diler/Chakana)', 'Qarz limiti', "Boshlang'ich qarz", "Qarz to'lov sanasi (YYYY-MM-DD)"],
    example: ['Ali Dilerov', '901234567', 'Diler', 5000000, 1200000, '2027-01-15'],
  },
  stock: { title: 'Ombor qoldiqlari', columns: ['Mahsulot nomi', 'Qoldiq', "O'rtacha tannarx (ixtiyoriy)"], example: ['PE100 quvur 110mm', 1000, 18500] },
};
const OPTIONAL = { stock: ["O'rtacha tannarx (ixtiyoriy)"] };
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

function template(kind) {
  const k = KINDS[kind];
  if (!k) throw new PipeError("Noma'lum shablon", 404);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([k.columns]), k.title.slice(0, 31));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([k.columns, k.example]), 'Namuna');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function readRows(buffer, kind) {
  let wb;
  try { wb = XLSX.read(buffer, { type: 'buffer', cellDates: true }); } catch { throw new PipeError("Excel faylni o'qib bo'lmadi (.xlsx bo'lishi kerak)"); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new PipeError("Faylda varaq yo'q");
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
  const header = (grid[0] || []).map((h) => String(h).trim());
  const missing = KINDS[kind].columns.filter((c) => !(OPTIONAL[kind] || []).includes(c) && !header.includes(c));
  if (missing.length) throw new PipeError(`Ustunlar topilmadi: ${missing.join(', ')}. Tayyor shablondan foydalaning.`);
  const rows = [];
  grid.slice(1).forEach((vals, i) => {
    if (vals.every((v) => v === '' || v == null)) return;
    const o = {};
    header.forEach((h, j) => { let v = vals[j]; if (v instanceof Date) v = v.toISOString().slice(0, 10); o[h] = v == null ? '' : v; });
    rows.push({ n: i + 2, o });
  });
  return rows;
}

async function importFile(actor, tenantId, kind, buffer) {
  if (!KINDS[kind]) throw new PipeError("Noma'lum import turi", 404);
  const rows = readRows(buffer, kind);
  if (!rows.length) throw new PipeError("Faylda ma'lumot qatorlari yo'q");
  const errors = [], plan = [], seen = new Set();
  const products = await prisma.pipeProduct.findMany({ where: { tenantId, deletedAt: null } });
  const byName = new Map(products.map((p) => [norm(p.name), p]));
  const clients = kind === 'customers' ? await prisma.client.findMany({ where: { tenantId }, select: { name: true, phone: true } }) : [];
  const clientNames = new Set(clients.map((c) => norm(c.name)));
  const clientPhones = new Set(clients.map((c) => normPhone(c.phone)).filter(Boolean));

  for (const { n, o } of rows) {
    try {
      if (kind === 'raw' || kind === 'products') {
        const name = str(o['Nomi'], 'Nomi').replace(/\s+/g, ' ');
        if (seen.has(norm(name))) throw new PipeError(`"${name}" faylda takrorlangan`);
        seen.add(norm(name));
        if (byName.has(norm(name))) throw new PipeError(`"${name}" allaqachon mavjud`);
        const minStock = optNum(o['Minimal qoldiq'], 'Minimal qoldiq', { min: 0 }) ?? 0;
        if (kind === 'raw') plan.push({ kind: 'RAW', name, unit: str(o['Birlik'], 'Birlik', { required: false }) || 'kg', minStock });
        else plan.push({
          kind: 'FINISHED', name, unit: str(o['Birlik'], 'Birlik', { required: false }) || 'metr', minStock,
          diameterMm: optNum(o['Diametr (mm)'], 'Diametr', { min: 0 }), wallMm: optNum(o['Devor qalinligi (mm)'], 'Devor qalinligi', { min: 0 }),
          pressureClass: str(o['Bosim klassi'], 'Bosim klassi', { required: false }), retailPrice: num(o['Chakana narx'], 'Chakana narx', { min: 0, allowZero: false }), dealerPrice: optNum(o['Diler narx'], 'Diler narx', { min: 0 }),
        });
      } else if (kind === 'customers') {
        const name = str(o['Ismi'], 'Ismi').replace(/\s+/g, ' ');
        if (seen.has(norm(name))) throw new PipeError(`"${name}" faylda takrorlangan`);
        seen.add(norm(name));
        if (clientNames.has(norm(name))) throw new PipeError(`"${name}" xaridori allaqachon bor`);
        const t = norm(o['Turi (Diler/Chakana)'] || 'Diler');
        if (!['diler', 'chakana'].includes(t)) throw new PipeError("Turi 'Diler' yoki 'Chakana' bo'lishi kerak");
        let phone = null;
        if (o['Telefon'] !== '') { phone = normPhone(o['Telefon']); if (!phone) throw new PipeError("Telefon raqami noto'g'ri"); if (clientPhones.has(phone)) throw new PipeError(`Telefon ${phone} boshqa xaridorda bor`); clientPhones.add(phone); }
        const due = o["Qarz to'lov sanasi (YYYY-MM-DD)"] === '' ? null : day(o["Qarz to'lov sanasi (YYYY-MM-DD)"], "Qarz to'lov sanasi");
        plan.push({ name, phone, clientType: t === 'diler' ? 'DEALER' : 'RETAIL', creditLimit: optNum(o['Qarz limiti'], 'Qarz limiti', { min: 0 }), debt: Math.round(optNum(o["Boshlang'ich qarz"], "Boshlang'ich qarz", { min: 0 }) ?? 0), due });
      } else {
        const name = str(o['Mahsulot nomi'], 'Mahsulot nomi');
        const p = byName.get(norm(name));
        if (!p) throw new PipeError(`"${name}" mahsuloti topilmadi (avval mahsulotni import qiling)`);
        plan.push({ id: p.id, qty: num(o['Qoldiq'], 'Qoldiq', { min: 0 }), cost: optNum(o["O'rtacha tannarx (ixtiyoriy)"], 'Tannarx', { min: 0 }) });
      }
    } catch (e) { errors.push({ row: n, message: e.message }); }
  }
  if (errors.length) return { ok: false, imported: 0, errors };

  if (kind === 'stock') for (const s of plan) await production.adjustStock(actor, tenantId, s.id, s.qty, s.cost ?? undefined, 'Excel import');
  else if (kind === 'customers') {
    await prisma.$transaction(plan.map((p) => prisma.client.create({ data: { tenantId, name: p.name, phone: p.phone, clientType: p.clientType, creditLimit: p.creditLimit, debt: p.debt, debtDate: p.due ? new Date(p.due + 'T00:00:00Z') : null } })));
  } else await prisma.$transaction(plan.map((p) => prisma.pipeProduct.create({ data: { tenantId, ...p } })));
  await logAudit('PipeImport.create', JSON.stringify({ kind, count: plan.length }), actor && actor.id, actor && actor.email).catch(() => {});
  return { ok: true, imported: plan.length, errors: [] };
}

module.exports = { KINDS, template, importFile };
