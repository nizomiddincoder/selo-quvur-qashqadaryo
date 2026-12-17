/**
 * DAVOMAT (HR) — /api/attendance
 * ═══════════════════════════════════════════════════════════════
 * Hisob mantig'i src/services/attendance.js da (sof funksiyalar).
 * Bu yerda — kirish nazorati, tekshiruv va javob shakli.
 *
 * Ruxsatlar:
 *   bo'lim 'attendance'      — sahifa va o'z davomatini ko'rish
 *   'attendance.view_all'    — barcha xodimlarni ko'rish + Excel
 *   'attendance.edit'        — qo'lda tuzatish (sababli, ta'til, vaqt)
 *   admin                    — hammasi + sozlamalar
 * view_all bo'lmagan xodim HAR QANDAY so'rovda faqat o'zini ko'radi —
 * bu serverda majburlanadi, interfeysdagi yashirish faqat qulaylik.
 */
const express = require('express');
const XLSX = require('xlsx');
const prisma = require('../config/database');
const { protect, requireRole, requireSection, requirePermission, hasPermission } = require('../middleware/auth');
const { logAudit, getAuditContext } = require('../middleware/auditLog');
const att = require('../services/attendance');

const router = express.Router();
router.use(protect);
router.use(requireRole('admin', 'manager', 'operator'));
router.use(requireSection('attendance'));

const userSelect = { id: true, fullName: true, name: true, email: true, role: true, createdAt: true };

const canViewAll = (user) => hasPermission(user, 'attendance.view_all');

/**
 * Ko'rinadigan xodimlar ro'yxati. view_all bo'lmasa — faqat o'zi
 * (ro'yxat hech qachon boshqa xodimni o'z ichiga olmaydi).
 */
async function visibleUsers(req) {
  const tenantId = req.user.tenantId;
  if (canViewAll(req.user)) {
    return prisma.user.findMany({
      where: { tenantId, isActive: true },
      select: userSelect,
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }]
    });
  }
  const me = await prisma.user.findFirst({ where: { id: req.user.id, tenantId }, select: userSelect });
  return me ? [me] : [];
}

function monthParam(req, res) {
  const month = req.query.month ? String(req.query.month) : att.todayStr().slice(0, 7);
  if (!att.isValidMonth(month)) {
    res.status(400).json({ message: "Oy YYYY-MM formatida bo'lishi kerak" });
    return null;
  }
  return month;
}

async function readConfig(tenantId) {
  const s = await prisma.companySettings.findFirst({ where: { tenantId }, select: { attendanceConfig: true } });
  return att.parseConfig(s && s.attendanceConfig);
}

// ── Sozlama ────────────────────────────────────────────────────────

router.get('/config', async (req, res, next) => {
  try {
    const config = await readConfig(req.user.tenantId);
    // Interfeys qaysi tugmalarni ko'rsatishni shu yerdan biladi
    res.json({
      config,
      today: att.todayStr(),
      me: { id: req.user.id, role: req.user.role },
      can: {
        viewAll: canViewAll(req.user),
        edit: hasPermission(req.user, 'attendance.edit'),
        settings: req.user.role === 'admin'
      }
    });
  } catch (err) { next(err); }
});

router.patch('/config', requireRole('admin'), async (req, res, next) => {
  try {
    const tenantId = req.user.tenantId;
    const body = req.body && req.body.config ? req.body.config : req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ message: "Sozlama obyekt bo'lishi kerak" });
    }
    // Qisman yangilash: kelmagan maydonlar joriy qiymatda qoladi, lekin
    // natija BUTUNLAY qattiq tekshiriladi.
    const current = await readConfig(tenantId);
    const v = att.validateConfig({ ...current, ...body });
    if (!v.ok) return res.status(400).json({ message: v.error });

    const raw = JSON.stringify(v.config);
    await prisma.companySettings.upsert({ where: { tenantId }, update: { attendanceConfig: raw }, create: { tenantId, attendanceConfig: raw } });
    const ctx = getAuditContext(req);
    logAudit('ATTENDANCE_CONFIG', `tenant=${tenantId} ${raw}`, ctx.userId, ctx.userEmail, ctx.ipAddress, ctx.userAgent);
    res.json({ message: 'Saqlandi', config: v.config });
  } catch (err) { next(err); }
});

// ── Ko'rish ────────────────────────────────────────────────────────

router.get('/day', async (req, res, next) => {
  try {
    const date = req.query.date ? String(req.query.date) : att.todayStr();
    if (!att.isValidDate(date)) return res.status(400).json({ message: "Sana YYYY-MM-DD formatida bo'lishi kerak" });
    const users = await visibleUsers(req);
    const data = await att.buildDay(prisma, req.user.tenantId, users, date);
    res.json({ ...data, scope: canViewAll(req.user) ? 'all' : 'self' });
  } catch (err) { next(err); }
});

router.get('/month', async (req, res, next) => {
  try {
    const month = monthParam(req, res);
    if (!month) return;
    const users = await visibleUsers(req);
    const data = await att.buildMonth(prisma, req.user.tenantId, users, month);
    res.json({ ...data, scope: canViewAll(req.user) ? 'all' : 'self' });
  } catch (err) { next(err); }
});

router.get('/me', async (req, res, next) => {
  try {
    const month = monthParam(req, res);
    if (!month) return;
    const me = await prisma.user.findFirst({ where: { id: req.user.id, tenantId: req.user.tenantId }, select: userSelect });
    if (!me) return res.status(404).json({ message: 'Xodim topilmadi' });
    const data = await att.buildMonth(prisma, req.user.tenantId, [me], month);
    res.json({ ...data, scope: 'self', row: data.rows[0] });
  } catch (err) { next(err); }
});

// ── Excel ──────────────────────────────────────────────────────────

const STATUS_LABEL = {
  present: 'Keldi', late: 'Kechikdi', absent: 'Kelmadi', excused: 'Sababli',
  vacation: "Ta'til", sick: 'Kasal', dayoff: 'Dam olish'
};
// Matritsada qisqa belgi — 31 ustun keng so'zlar bilan o'qib bo'lmaydi
const STATUS_CODE = {
  present: 'K', late: 'KCH', absent: 'YO', excused: 'S', vacation: 'T', sick: 'B', dayoff: 'D'
};

/**
 * Varaq yasash: har katak aniq turi bilan (satr 's' yoki son 'n').
 * Formula ('f') hech qachon yozilmaydi — xodim ismi yoki izoh "=..." bilan
 * boshlansa ham Excel uni matn sifatida ko'rsatadi (CSV/formula injection).
 */
function sheetFromRows(rows, widths) {
  const ws = {};
  rows.forEach((row, r) => {
    row.forEach((val, c) => {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (typeof val === 'number' && Number.isFinite(val)) ws[addr] = { t: 'n', v: val };
      else ws[addr] = { t: 's', v: val == null ? '' : String(val) };
    });
  });
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 1);
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: cols - 1 } });
  if (widths) ws['!cols'] = widths.map(w => ({ wch: w }));
  return ws;
}

router.get('/export', requirePermission('attendance.view_all'), async (req, res, next) => {
  try {
    const month = monthParam(req, res);
    if (!month) return;
    const users = await visibleUsers(req);
    const data = await att.buildMonth(prisma, req.user.tenantId, users, month);

    // 1-varaq: matritsa (xodim × kun) + jami
    const head = ['Xodim', 'Lavozim', ...data.days.map(d => String(d.day)),
      'Keldi', 'Kechikdi', 'Kelmadi', 'Sababli', 'Kechikish (daq)', 'Ishlangan (soat)', 'Ish kunlari'];
    const matrix = [head, ...data.rows.map(r => [
      r.name, r.role || '',
      ...r.days.map(d => (d.status ? STATUS_CODE[d.status] || d.status : '')),
      r.totals.present, r.totals.late, r.totals.absent, r.totals.excusedTotal,
      r.totals.totalLateMinutes, r.totals.totalWorkedHours, r.totals.workDays
    ])];
    matrix.push([]);
    matrix.push(['Belgilar:', Object.keys(STATUS_CODE).map(k => `${STATUS_CODE[k]} — ${STATUS_LABEL[k]}`).join(';  ')]);
    const ws1 = sheetFromRows(matrix, [24, 12, ...data.days.map(() => 5), 8, 9, 9, 9, 14, 15, 11]);

    // 2-varaq: batafsil kunlik ro'yxat
    const detail = [['Sana', 'Xodim', 'Holat', 'Kirish', 'Chiqish', 'Ishlangan (soat)', 'Kechikish (daq)', 'Manba', 'Izoh']];
    for (const r of data.rows) {
      for (const d of r.days) {
        if (!d.status) continue;
        detail.push([
          d.date, r.name, STATUS_LABEL[d.status] || d.status,
          d.checkInTime || '', d.checkOutTime || '',
          Math.round((d.workedMinutes / 60) * 10) / 10, d.lateMinutes,
          d.source === 'manual' ? "Qo'lda" : 'Avtomatik', d.note || ''
        ]);
      }
    }
    const ws2 = sheetFromRows(detail, [12, 24, 12, 8, 8, 15, 14, 11, 40]);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws1, 'Davomat');
    XLSX.utils.book_append_sheet(wb, ws2, 'Batafsil');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    // month regex bilan tekshirilgan — fayl nomiga faqat [0-9-] tushadi
    const fname = `Davomat_${month}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err) { next(err); }
});

// ── Qo'lda tuzatish ────────────────────────────────────────────────

/**
 * Umumiy tekshiruv: userId shu tenantda bo'lishi, sana to'g'ri bo'lishi.
 * Boshqa tenant xodimi uchun 404 (403 emas) — mavjudligini ham oshkor
 * qilmaymiz.
 */
async function resolveTarget(req, res) {
  const userId = Number(req.params.userId);
  const date = String(req.params.date || '');
  if (!Number.isInteger(userId) || userId <= 0) {
    res.status(400).json({ message: "Noto'g'ri xodim ID" });
    return null;
  }
  if (!att.isValidDate(date)) {
    res.status(400).json({ message: "Sana YYYY-MM-DD formatida bo'lishi kerak" });
    return null;
  }
  const target = await prisma.user.findFirst({
    where: { id: userId, tenantId: req.user.tenantId },
    select: { id: true, fullName: true, name: true, email: true }
  });
  if (!target) {
    res.status(404).json({ message: 'Xodim topilmadi' });
    return null;
  }
  // Boshqa xodimni tuzatish uchun uni KO'RA olish ham kerak. O'z
  // davomatini esa faqat admin tuzata oladi — aks holda "edit" ruxsati
  // bor xodim o'z kechikishini "sababli"ga aylantirib qo'yishi mumkin edi.
  if (target.id === req.user.id) {
    if (req.user.role !== 'admin') {
      res.status(403).json({ message: "O'z davomatingizni tuzata olmaysiz — rahbaringizga murojaat qiling" });
      return null;
    }
  } else if (!canViewAll(req.user)) {
    res.status(403).json({ message: "Bu amalni bajarishga ruxsatingiz yo'q", permission: 'attendance.view_all' });
    return null;
  }
  return { target, userId, date };
}

function parseTime(v) {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  if (typeof v !== 'string' || !att.HHMM_RE.test(v)) return { ok: false };
  return { ok: true, value: v };
}

router.put('/:userId/:date', requirePermission('attendance.edit'), async (req, res, next) => {
  try {
    const t = await resolveTarget(req, res);
    if (!t) return;
    const { userId, date } = t;
    const body = req.body || {};

    const status = body.status;
    if (typeof status !== 'string' || !att.STATUSES.includes(status)) {
      return res.status(400).json({ message: "Noto'g'ri holat" });
    }

    const today = att.todayStr();
    if (date > att.addDays(today, att.MAX_FUTURE_DAYS)) {
      return res.status(400).json({ message: `Faqat ${att.MAX_FUTURE_DAYS} kun oldinga rejalashtirish mumkin` });
    }
    if (date > today && !att.FUTURE_ALLOWED.includes(status)) {
      return res.status(400).json({ message: "Kelajak sanaga faqat ta'til, sababli, kasal yoki dam olish qo'yiladi" });
    }

    const ci = parseTime(body.checkIn);
    const co = parseTime(body.checkOut);
    if (!ci.ok || !co.ok) return res.status(400).json({ message: "Vaqt HH:MM formatida bo'lishi kerak" });
    let checkIn = null, checkOut = null;
    // Vaqt faqat "keldi"/"kechikdi" uchun saqlanadi — "kasal" kuniga
    // kelish vaqti yozilsa, ishlangan soat noto'g'ri hisoblanardi.
    if (att.TIMED_STATUSES.includes(status)) {
      checkIn = ci.value ? att.zonedToUtc(date, ci.value) : null;
      checkOut = co.value ? att.zonedToUtc(date, co.value) : null;
      if (checkIn && checkOut && checkOut < checkIn) {
        return res.status(400).json({ message: "Ketish vaqti kelish vaqtidan oldin bo'lishi mumkin emas" });
      }
    }

    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      return res.status(400).json({ message: "Izoh matn bo'lishi kerak" });
    }
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null;

    const tenantId = req.user.tenantId;
    const data = { status, checkIn, checkOut, note, editedById: req.user.id };
    const saved = await prisma.attendanceRecord.upsert({
      where: { tenantId_userId_date: { tenantId, userId, date } },
      update: data,
      create: { tenantId, userId, date, ...data }
    });

    const ctx = getAuditContext(req);
    logAudit('ATTENDANCE_EDIT',
      `tenant=${tenantId} user=${userId} date=${date} status=${status}` +
      `${checkIn ? ' in=' + att.fmtTime(checkIn) : ''}${checkOut ? ' out=' + att.fmtTime(checkOut) : ''}` +
      `${note ? ' note=' + note.slice(0, 200) : ''}`,
      ctx.userId, ctx.userEmail, ctx.ipAddress, ctx.userAgent);

    res.json({
      message: 'Saqlandi',
      record: {
        id: saved.id, userId, date, status: saved.status, note: saved.note,
        checkInTime: att.fmtTime(saved.checkIn), checkOutTime: att.fmtTime(saved.checkOut),
        editedById: saved.editedById
      }
    });
  } catch (err) { next(err); }
});

router.delete('/:userId/:date', requirePermission('attendance.edit'), async (req, res, next) => {
  try {
    const t = await resolveTarget(req, res);
    if (!t) return;
    const { userId, date } = t;
    const tenantId = req.user.tenantId;
    const del = await prisma.attendanceRecord.deleteMany({ where: { tenantId, userId, date } });
    if (!del.count) return res.status(404).json({ message: "Qo'lda kiritilgan yozuv topilmadi" });
    const ctx = getAuditContext(req);
    logAudit('ATTENDANCE_RESET', `tenant=${tenantId} user=${userId} date=${date} (avtomatikka qaytarildi)`,
      ctx.userId, ctx.userEmail, ctx.ipAddress, ctx.userAgent);
    res.json({ message: 'Avtomatik hisobga qaytarildi' });
  } catch (err) { next(err); }
});

module.exports = router;
