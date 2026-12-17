/**
 * DAVOMAT (HR) — hisoblash xizmati
 * ═══════════════════════════════════════════════════════════════
 * Manbalar (ustunlik tartibida):
 *   1) attendance_records — QO'LDA kiritilgan/tuzatilgan kun. Har doim
 *      ustun: rahbar "sababli" yoki "ta'til" deb belgilagan bo'lsa,
 *      avtomatik "kelmadi" uni bosib ketmasligi kerak.
 *   2) user_session_logs — ilovaning presence heartbeat'i yozadigan kunlik
 *      sessiya (firstLogin = kelish, lastPing = ketish). Avtomatik qiymat.
 *   3) Hech narsa yo'q — ish kuni bo'lsa "kelmadi", dam kuni "dayoff".
 *
 * BARCHA sana/vaqt hisobi aniq Asia/Tashkent bo'yicha (Intl orqali)
 * qilinadi — server TZ'iga tayanmaymiz: Railway konteyneri UTC'da
 * ishlaydi, lokal mashina esa Toshkentda — natija bir xil bo'lishi shart.
 *
 * Bu fayldagi hisob funksiyalari SOF (bazaga murojaat qilmaydi) — ular
 * tests/attendance.test.js da to'g'ridan-to'g'ri tekshiriladi. Bazadan
 * o'qish faqat loadRange() da, bir oraliq uchun bir necha so'rov bilan.
 */

const TZ = 'Asia/Tashkent';

const STATUSES = ['present', 'late', 'absent', 'excused', 'vacation', 'sick', 'dayoff'];
// Kelajak sanaga faqat rejalashtiriladigan holatlar qo'yiladi (ta'til
// rejasi, oldindan kelishilgan javob). "Keldi"/"kechikdi" ni oldindan
// yozib qo'yish davomatni soxtalashtirish bo'lardi.
const FUTURE_ALLOWED = ['vacation', 'excused', 'sick', 'dayoff'];
const MAX_FUTURE_DAYS = 30;
// Vaqt (kelish/ketish) faqat "keldi"/"kechikdi" uchun ma'noli.
const TIMED_STATUSES = ['present', 'late'];

const DEFAULT_CONFIG = Object.freeze({
  workStart: '09:00',
  workEnd: '18:00',
  graceMinutes: 10,
  workDays: [1, 2, 3, 4, 5, 6], // JS getDay: 0=Yak, 1=Du ... 6=Sha
  minHoursForFullDay: 4
});

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// ── Sana/vaqt yordamchilari (Asia/Tashkent) ─────────────────────────

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});

/** Instant → Toshkentdagi devor soati qismlari. */
function tzParts(instant) {
  const out = {};
  for (const p of partsFmt.formatToParts(new Date(instant))) out[p.type] = p.value;
  // Ba'zi ICU versiyalari yarim tunni "24" deb beradi
  const hour = out.hour === '24' ? 0 : Number(out.hour);
  return {
    date: `${out.year}-${out.month}-${out.day}`,
    hour, minute: Number(out.minute), second: Number(out.second),
    minutes: hour * 60 + Number(out.minute)
  };
}

/** Toshkentdagi bugungi sana (YYYY-MM-DD). */
function todayStr(now = new Date()) {
  return tzParts(now).date;
}

/** Instant → Toshkent bo'yicha "HH:MM" (yoki null). */
function fmtTime(instant) {
  if (!instant) return null;
  const d = new Date(instant);
  if (isNaN(d.getTime())) return null;
  const p = tzParts(d);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * Toshkentdagi "sana + HH:MM" → UTC instant (Date).
 * Toshkentda 1991 yildan beri yozgi vaqt yo'q (doim UTC+5), lekin
 * ofsetni qattiq yozmasdan Intl'dan olamiz — kelajakda qoida o'zgarsa
 * ham, kod tzdata bilan birga to'g'ri ishlayveradi.
 */
function zonedToUtc(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mi] = String(hhmm || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mi, 0);
  const p = tzParts(guess);
  const [py, pm, pd] = p.date.split('-').map(Number);
  const asIfUtc = Date.UTC(py, pm - 1, pd, p.hour, p.minute, p.second);
  const offsetMs = asIfUtc - guess;
  return new Date(guess - offsetMs);
}

/** Haqiqiy kalendar sanasimi (2026-02-30 kabi qiymatlarni rad etadi). */
function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidMonth(s) {
  return typeof s === 'string' && MONTH_RE.test(s);
}

/** Kalendar hafta kuni — sana satridan, TZ'ga bog'liq emas. */
function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** Oyning barcha kunlari: ['2026-10-01', ...]. */
function monthDays(month) {
  const [y, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out = [];
  for (let i = 1; i <= count; i++) out.push(`${month}-${String(i).padStart(2, '0')}`);
  return out;
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// ── Sozlama ────────────────────────────────────────────────────────

/**
 * Bazadagi JSON'ni O'QISH — yumshoq: buzilgan yoki eskirgan maydon
 * standart qiymat bilan almashtiriladi. Sahifa sozlama xatosi tufayli
 * butunlay ishlamay qolmasligi kerak (yozish esa qattiq tekshiriladi).
 */
function parseConfig(raw) {
  let obj = null;
  if (raw && typeof raw === 'object') obj = raw;
  else if (typeof raw === 'string' && raw.trim()) {
    try { obj = JSON.parse(raw); } catch (_) { obj = null; }
  }
  const cfg = { ...DEFAULT_CONFIG, workDays: [...DEFAULT_CONFIG.workDays] };
  if (!obj || typeof obj !== 'object') return cfg;
  const v = validateConfig({ ...cfg, ...obj });
  if (v.ok) return v.config;
  // Har maydonni alohida tekshirib, yaroqlilarini saqlab qolamiz
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (!(key in obj)) continue;
    const single = validateConfig({ ...cfg, [key]: obj[key] });
    if (single.ok) Object.assign(cfg, { [key]: single.config[key] });
  }
  return cfg;
}

/**
 * Sozlamani YOZISHdan oldin qattiq tekshirish.
 * Qaytaradi: { ok: true, config } yoki { ok: false, error }.
 */
function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: "Sozlama obyekt bo'lishi kerak" };
  }
  const unknown = Object.keys(input).filter(k => !(k in DEFAULT_CONFIG));
  if (unknown.length) return { ok: false, error: `Noma'lum maydon: ${unknown.join(', ')}` };

  const { workStart, workEnd, graceMinutes, workDays, minHoursForFullDay } = input;
  if (typeof workStart !== 'string' || !HHMM_RE.test(workStart)) {
    return { ok: false, error: "Ish boshlanishi HH:MM formatida bo'lishi kerak (masalan 09:00)" };
  }
  if (typeof workEnd !== 'string' || !HHMM_RE.test(workEnd)) {
    return { ok: false, error: "Ish tugashi HH:MM formatida bo'lishi kerak (masalan 18:00)" };
  }
  if (toMinutes(workEnd) <= toMinutes(workStart)) {
    return { ok: false, error: "Ish tugash vaqti boshlanishidan keyin bo'lishi kerak" };
  }
  if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 120) {
    return { ok: false, error: "Kechikish muhlati 0–120 daqiqa oralig'idagi butun son bo'lishi kerak" };
  }
  if (!Array.isArray(workDays) || workDays.length === 0 || workDays.length > 7
      || !workDays.every(d => Number.isInteger(d) && d >= 0 && d <= 6)
      || new Set(workDays).size !== workDays.length) {
    return { ok: false, error: "Ish kunlari 0–6 oralig'idagi takrorlanmas sonlar ro'yxati bo'lishi kerak (kamida bitta)" };
  }
  if (typeof minHoursForFullDay !== 'number' || !Number.isFinite(minHoursForFullDay)
      || minHoursForFullDay < 0 || minHoursForFullDay > 24) {
    return { ok: false, error: "To'liq kun uchun minimal soat 0–24 oralig'ida bo'lishi kerak" };
  }
  return {
    ok: true,
    config: {
      workStart, workEnd, graceMinutes,
      workDays: [...workDays].sort((a, b) => a - b),
      minHoursForFullDay
    }
  };
}

function isWorkDay(dateStr, config) {
  return config.workDays.includes(weekdayOf(dateStr));
}

// ── Kunlik holat hisoblash (SOF funksiya) ──────────────────────────

function diffMinutes(a, b) {
  return Math.max(0, Math.floor((new Date(b).getTime() - new Date(a).getTime()) / 60000));
}

/**
 * Bitta xodimning bitta kuni.
 *
 * @param {object} p
 * @param {string} p.date        YYYY-MM-DD (Toshkent)
 * @param {object} p.config      parseConfig() natijasi
 * @param {object} [p.record]    AttendanceRecord (qo'lda) yoki null
 * @param {object} [p.session]   UserSessionLog yoki null
 * @param {Date}   [p.now]       hozirgi vaqt (test uchun almashtiriladi)
 * @param {string} [p.since]     xodim tizimga qo'shilgan sana — undan oldingi
 *                               kunlar "kelmadi" deb hisoblanmaydi
 * @returns {{status, source, checkIn, checkOut, workedMinutes, lateMinutes, note, short}}
 *          status === null — hali hisoblab bo'lmaydi (kelajak / ish boshlanmagan)
 */
function computeDay({ date, config, record = null, session = null, now = new Date(), since = null }) {
  const cfg = config || DEFAULT_CONFIG;
  const startAt = zonedToUtc(date, cfg.workStart);
  const lateAfter = new Date(startAt.getTime() + cfg.graceMinutes * 60000);
  const workDay = isWorkDay(date, cfg);

  const result = {
    status: null, source: null, checkIn: null, checkOut: null,
    workedMinutes: 0, lateMinutes: 0, note: null, short: false
  };

  // Kechikish ish BOSHLANISHIDAN hisoblanadi (muhlat — faqat bag'rikenglik
  // chegarasi): 09:12 da kelgan, muhlat 10 daq → 12 daqiqa kechikkan.
  const lateOf = (checkIn) => (checkIn ? diffMinutes(startAt, checkIn) : 0);
  const fillTimes = (checkIn, checkOut) => {
    result.checkIn = checkIn ? new Date(checkIn) : null;
    result.checkOut = checkOut ? new Date(checkOut) : null;
    if (result.checkIn && result.checkOut) {
      result.workedMinutes = diffMinutes(result.checkIn, result.checkOut);
      result.short = result.workedMinutes < Math.round(cfg.minHoursForFullDay * 60);
    }
  };

  // 1) Qo'lda kiritilgan yozuv — har doim ustun
  if (record) {
    result.status = record.status;
    result.source = 'manual';
    result.note = record.note || null;
    if (TIMED_STATUSES.includes(record.status)) {
      // Rahbar faqat holatni tuzatib, vaqtni kiritmagan bo'lsa —
      // avtomatik yozilgan vaqtlar ko'rsatiladi (ma'lumot yo'qolmasin).
      fillTimes(record.checkIn || (session && session.firstLogin) || null,
                record.checkOut || (session && session.lastPing) || null);
      if (record.status === 'late') result.lateMinutes = lateOf(result.checkIn);
    }
    return result;
  }

  // 2) Avtomatik — sessiya jurnali
  if (session && session.firstLogin) {
    result.source = 'auto';
    fillTimes(session.firstLogin, session.lastPing || session.firstLogin);
    if (workDay && result.checkIn > lateAfter) {
      result.status = 'late';
      result.lateMinutes = lateOf(result.checkIn);
    } else {
      // Dam kunida ishlagan bo'lsa ham "keldi" — kechikish tushunchasi yo'q
      result.status = 'present';
    }
    return result;
  }

  // 3) Ma'lumot yo'q
  if (since && date < since) return result;          // hali ishga olinmagan
  if (!workDay) { result.status = 'dayoff'; result.source = 'auto'; return result; }
  const today = todayStr(now);
  if (date > today) return result;                    // kelajak
  if (date === today && new Date(now) <= lateAfter) return result; // hali vaqt bor
  result.status = 'absent';
  result.source = 'auto';
  return result;
}

// ── Jamlash ────────────────────────────────────────────────────────

const EXCUSED_GROUP = ['excused', 'vacation', 'sick'];

function emptyTotals() {
  return {
    present: 0, late: 0, absent: 0, excused: 0, vacation: 0, sick: 0, dayoff: 0,
    excusedTotal: 0, attended: 0, shortDays: 0,
    totalLateMinutes: 0, totalWorkedMinutes: 0, totalWorkedHours: 0, workDays: 0
  };
}

function addToTotals(t, day) {
  if (!day || !day.status) return;
  if (t[day.status] !== undefined) t[day.status]++;
  if (EXCUSED_GROUP.includes(day.status)) t.excusedTotal++;
  if (day.status === 'present' || day.status === 'late') t.attended++;
  if (day.short) t.shortDays++;
  t.totalLateMinutes += day.lateMinutes || 0;
  t.totalWorkedMinutes += day.workedMinutes || 0;
}

function finishTotals(t) {
  t.totalWorkedHours = Math.round((t.totalWorkedMinutes / 60) * 10) / 10;
  return t;
}

/** Kunlik ro'yxat uchun xulosa kartalari. */
function summarizeDay(rows) {
  const s = { total: rows.length, present: 0, late: 0, arrived: 0, absent: 0, excused: 0, dayoff: 0, pending: 0 };
  for (const r of rows) {
    if (!r.status) { s.pending++; continue; }
    if (r.status === 'present') s.present++;
    else if (r.status === 'late') s.late++;
    else if (r.status === 'absent') s.absent++;
    else if (EXCUSED_GROUP.includes(r.status)) s.excused++;
    else if (r.status === 'dayoff') s.dayoff++;
  }
  s.arrived = s.present + s.late;
  return s;
}

// ── Bazadan o'qish ─────────────────────────────────────────────────

const key = (userId, date) => `${userId}|${date}`;

/**
 * Oraliq uchun barcha ma'lumot — 3 ta so'rov (sozlama, sessiyalar,
 * qo'lda yozuvlar), kun yoki xodim bo'yicha tsikl ichida so'rov YO'Q.
 *
 * DIQQAT: user_session_logs.tenantId ga tayanmaymiz — heartbeat yozuvni
 * tenantId'siz yaratadi (standart 1 tushadi). Shuning uchun sessiyalar
 * FAQAT shu tenantga tegishli userId'lar bo'yicha filtrlanadi; userId
 * ro'yxatining o'zi tenant bo'yicha olingan.
 */
async function loadRange(prisma, tenantId, userIds, from, to) {
  const [settings, sessions, records] = await Promise.all([
    prisma.companySettings.findFirst({ where: { tenantId }, select: { attendanceConfig: true } }),
    userIds.length ? prisma.userSessionLog.findMany({
      where: { userId: { in: userIds }, date: { gte: from, lte: to } },
      select: { userId: true, date: true, firstLogin: true, lastPing: true }
    }) : [],
    userIds.length ? prisma.attendanceRecord.findMany({
      where: { tenantId, userId: { in: userIds }, date: { gte: from, lte: to } }
    }) : []
  ]);
  const sessionMap = new Map(sessions.map(s => [key(s.userId, s.date), s]));
  const recordMap = new Map(records.map(r => [key(r.userId, r.date), r]));
  return { config: parseConfig(settings && settings.attendanceConfig), sessionMap, recordMap };
}

/** Javobga chiqadigan bitta kun (JSON-ga qulay shakl). */
function serializeDay(date, d) {
  return {
    date,
    status: d.status,
    source: d.source,
    checkIn: d.checkIn ? d.checkIn.toISOString() : null,
    checkOut: d.checkOut ? d.checkOut.toISOString() : null,
    checkInTime: fmtTime(d.checkIn),
    checkOutTime: fmtTime(d.checkOut),
    workedMinutes: d.workedMinutes,
    lateMinutes: d.lateMinutes,
    note: d.note,
    short: d.short
  };
}

function userLabel(u) {
  return u.fullName || u.name || u.email || `#${u.id}`;
}

function sinceOf(u) {
  return u.createdAt ? todayStr(u.createdAt) : null;
}

/** Bitta kun — xodimlar ro'yxati + xulosa. */
async function buildDay(prisma, tenantId, users, date, now = new Date()) {
  const ids = users.map(u => u.id);
  const { config, sessionMap, recordMap } = await loadRange(prisma, tenantId, ids, date, date);
  const rows = users.map(u => ({
    userId: u.id, name: userLabel(u), role: u.role,
    ...serializeDay(date, computeDay({
      date, config, now, since: sinceOf(u),
      record: recordMap.get(key(u.id, date)) || null,
      session: sessionMap.get(key(u.id, date)) || null
    }))
  }));
  return { date, today: todayStr(now), config, rows, summary: summarizeDay(rows) };
}

/** Oy — har xodim uchun kunma-kun massiv va jami ko'rsatkichlar. */
async function buildMonth(prisma, tenantId, users, month, now = new Date()) {
  const days = monthDays(month);
  const ids = users.map(u => u.id);
  const { config, sessionMap, recordMap } = await loadRange(prisma, tenantId, ids, days[0], days[days.length - 1]);
  const workDays = days.filter(d => isWorkDay(d, config)).length;
  const rows = users.map(u => {
    const totals = emptyTotals();
    totals.workDays = workDays;
    const since = sinceOf(u);
    const list = days.map(date => {
      const d = computeDay({
        date, config, now, since,
        record: recordMap.get(key(u.id, date)) || null,
        session: sessionMap.get(key(u.id, date)) || null
      });
      addToTotals(totals, d);
      return serializeDay(date, d);
    });
    return { userId: u.id, name: userLabel(u), role: u.role, days: list, totals: finishTotals(totals) };
  });
  return {
    month, today: todayStr(now), config,
    days: days.map(d => ({ date: d, day: Number(d.slice(8)), weekday: weekdayOf(d), workDay: isWorkDay(d, config) })),
    rows
  };
}

module.exports = {
  TZ, STATUSES, FUTURE_ALLOWED, MAX_FUTURE_DAYS, TIMED_STATUSES, DEFAULT_CONFIG, HHMM_RE,
  tzParts, todayStr, fmtTime, zonedToUtc, isValidDate, isValidMonth, weekdayOf, addDays, monthDays,
  parseConfig, validateConfig, isWorkDay, computeDay, summarizeDay,
  emptyTotals, addToTotals, finishTotals,
  loadRange, buildDay, buildMonth, userLabel
};
