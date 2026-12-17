// QUVUR: xodimlar davomati Telegram bot orqali ("Keldim" / "Ketdim"). Xodim tizimga kirmaydi (User.staffOnly).
// Davomat yozuvi Selo'ning AttendanceRecord'iga yoziladi — /attendance sahifasi (kechikish, oylik statistika,
// qo'lda tuzatish) o'zgarishsiz ishlayveradi. Kechikishni Selo o'zi hisoblaydi (Sozlamalar → Davomat: ish vaqti, imtiyoz).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const prisma = require('../../config/database');
const notify = require('./notify');
const settings = require('./settings');
const { PipeError, ymd, str } = require('./util');

const KEYBOARD = { reply_markup: { keyboard: [[{ text: '✅ Keldim' }, { text: '🚪 Ketdim' }]], resize_keyboard: true } };
const geoKeyboard = (label) => ({ reply_markup: { keyboard: [[{ text: label, request_location: true }]], resize_keyboard: true, one_time_keyboard: true } });
const pending = new Map(); // chatId -> 'in' | 'out' (lokatsiya kutilmoqda)
const hm = (d) => new Date(d).toLocaleTimeString('uz', { timeZone: 'Asia/Tashkent', hour: '2-digit', minute: '2-digit', hour12: false });

const newCode = () => crypto.randomBytes(3).toString('hex').toUpperCase();

// ---- Xodimlar (tizimga kirmaydi) -----------------------------------------------------
async function saveEmployee(tenantId, data, id) {
  const fullName = str(data.name, 'Ismi');
  const phone = str(data.phone, 'Telefon', { required: false });
  if (id) {
    const u = await prisma.user.findFirst({ where: { id, tenantId, staffOnly: true } });
    if (!u) throw new PipeError('Xodim topilmadi', 404);
    return prisma.user.update({ where: { id }, data: { fullName, name: fullName, phone } });
  }
  const rand = crypto.randomBytes(6).toString('hex');
  return prisma.user.create({
    data: {
      tenantId, email: `xodim-${rand}@selo.local`, password: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10),
      fullName, name: fullName, phone, role: 'operator', isActive: true, staffOnly: true, linkCode: newCode(),
    },
  });
}
async function removeEmployee(tenantId, id) {
  const u = await prisma.user.findFirst({ where: { id, tenantId, staffOnly: true } });
  if (!u) throw new PipeError('Xodim topilmadi', 404);
  await prisma.user.update({ where: { id }, data: { isActive: false, tgChatId: null } }); // soft: davomat tarixi saqlanadi
}

// ---- Keldim / Ketdim ------------------------------------------------------------------
function distM(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
async function verifyLocation(tenantId, loc) {
  const s = await settings.all(tenantId);
  if (s.geo_enabled !== 'true') return;
  if (!loc) throw new PipeError('Lokatsiya yuborilmadi');
  const d = distM(Number(s.geo_lat), Number(s.geo_lng), loc.latitude, loc.longitude);
  if (d > (Number(s.geo_radius_m) || 200)) throw new PipeError(`Siz ish joyidan uzoqdasiz (${Math.round(d)} m)`);
}

async function checkIn(tenantId, userId, now = new Date(), loc = null) {
  await verifyLocation(tenantId, loc);
  const date = ymd(now);
  const ex = await prisma.attendanceRecord.findFirst({ where: { tenantId, userId, date } });
  if (ex && ex.checkIn) throw new PipeError(`Bugun allaqachon "Keldim" bosilgan (${hm(ex.checkIn)})`);
  return ex
    ? prisma.attendanceRecord.update({ where: { id: ex.id }, data: { checkIn: now, status: 'present' } })
    : prisma.attendanceRecord.create({ data: { tenantId, userId, date, status: 'present', checkIn: now } });
}
async function checkOut(tenantId, userId, now = new Date(), loc = null) {
  await verifyLocation(tenantId, loc);
  const ex = await prisma.attendanceRecord.findFirst({ where: { tenantId, userId, date: ymd(now) } });
  if (!ex || !ex.checkIn) throw new PipeError('Avval "Keldim" tugmasini bosing');
  if (ex.checkOut) throw new PipeError(`Bugun allaqachon "Ketdim" bosilgan (${hm(ex.checkOut)})`);
  return prisma.attendanceRecord.update({ where: { id: ex.id }, data: { checkOut: now } });
}

async function employeeByChat(tenantId, chatId) {
  return prisma.user.findFirst({ where: { tenantId, tgChatId: String(chatId), staffOnly: true, isActive: true } });
}

async function act(tenantId, chatId, emp, action, loc) {
  try {
    const rec = action === 'in' ? await checkIn(tenantId, emp.id, new Date(), loc) : await checkOut(tenantId, emp.id, new Date(), loc);
    await notify.send(tenantId, chatId, action === 'in' ? `✅ Keldingiz: ${hm(rec.checkIn)}` : `🚪 Ketdingiz: ${hm(rec.checkOut)}`, KEYBOARD);
  } catch (e) {
    await notify.send(tenantId, chatId, `❌ ${e.message}`, KEYBOARD);
  }
}

// Bitta xabarni qayta ishlaydi (testda to'g'ridan-to'g'ri chaqiriladi)
async function handleMessage(tenantId, m) {
  const chatId = String(m.chat.id);
  const text = (m.text || '').trim();
  const send = (t, extra) => notify.send(tenantId, chatId, t, extra).catch(() => {});

  if (m.location) {
    const action = pending.get(chatId), emp = await employeeByChat(tenantId, chatId);
    if (action && emp) { pending.delete(chatId); await act(tenantId, chatId, emp, action, m.location); }
    return;
  }
  if (!text) return;
  if (text.startsWith('/id')) return void send(`Chat ID: ${chatId}`);
  if (text.startsWith('/start')) {
    const code = text.split(/\s+/)[1];
    if (!code) return void send(`Salom! Sizning chat ID: ${chatId}\nXodim bo'lsangiz: /start KOD`);
    const u = await prisma.user.findFirst({ where: { tenantId, linkCode: code.toUpperCase(), staffOnly: true } });
    if (!u) return void send("❌ Kod noto'g'ri.");
    await prisma.user.update({ where: { id: u.id }, data: { tgChatId: chatId } });
    return void send(`Salom, ${u.fullName}! Ulandingiz. Quyidagi tugmalardan foydalaning.`, KEYBOARD);
  }
  const isIn = /keldim/i.test(text), isOut = /ketdim/i.test(text);
  if (!isIn && !isOut) return;
  const emp = await employeeByChat(tenantId, chatId);
  if (!emp) return void send("❌ Siz xodim sifatida ulanmagansiz. Admindan kod so'rang va /start KOD yuboring.");
  if (await settings.getBool(tenantId, 'geo_enabled')) {
    pending.set(chatId, isIn ? 'in' : 'out');
    return void send('📍 Lokatsiyangizni yuboring', geoKeyboard('📍 Lokatsiyani yuborish'));
  }
  await act(tenantId, chatId, emp, isIn ? 'in' : 'out', null);
}

// Long-polling (token bo'lsa). Selo'ning boshqa Telegram funksiyalari bilan to'qnashmaslik uchun faqat message turi.
let running = false;
async function startPolling(tenantId = 1) {
  if (running) return;
  running = true;
  let offset = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  (async function loop() {
    while (running) {
      try {
        if (!(await notify.tokenFor(tenantId))) { await sleep(20000); continue; }
        const updates = await notify.tgApi(tenantId, 'getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
        for (const u of updates) {
          offset = u.update_id + 1;
          if (u.message) await handleMessage(tenantId, u.message).catch((e) => console.error('[pipe.bot]', e.message));
        }
      } catch (e) {
        await sleep(/Conflict/i.test(e.message) ? 30000 : 8000); // boshqa getUpdates ishlayotgan bo'lsa kutamiz
      }
    }
  })();
}
const stopPolling = () => { running = false; };

module.exports = { saveEmployee, removeEmployee, checkIn, checkOut, handleMessage, startPolling, stopPolling };
