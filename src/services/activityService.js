const prisma = require('../config/database');

/**
 * XODIMLAR ONLAYN ISH VAQTI (Tahlil → "Operatorlar Online Ish Vaqti")
 *
 * Brauzer har 30 soniyada signal yuboradi (public/js/activityTracker.js):
 * aktiv yoki tanaffus (3 daqiqa harakatsiz / yorliq yashirin). Server oxirgi
 * signaldan beri o'tgan vaqtni shu holatga qo'shadi.
 *
 * Faqat HAQIQIY ma'lumot: bugun kirmagan xodim — "Bugun kirmagan", signal
 * 3,5 daqiqadan ko'p kelmagan — "Offline". (Ilgari bunday xodimlarga
 * to'qib chiqarilgan kelish vaqti va soatlar bilan "Aktiv" deb ko'rsatilardi.)
 */
const ACTIVE_GRACE_MS = 45 * 1000;   // shu vaqt ichida aktiv signal bo'lsa — boshqa yorliq ishlayapti

function getTodayStr() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tashkent',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date());
  } catch (e) {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}

function getTashkentHourAndMinutes(date) {
  if (!date) return { hour: 0, minute: 0 };
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tashkent',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const parts = formatter.format(new Date(date)).split(':');
    return { hour: parseInt(parts[0], 10) || 0, minute: parseInt(parts[1], 10) || 0 };
  } catch (e) {
    const d = new Date(date);
    return { hour: d.getHours(), minute: d.getMinutes() };
  }
}

function formatTimeHHMM(date) {
  if (!date) return '—';
  const d = new Date(date);
  if (isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('uz-UZ', {
      timeZone: 'Asia/Tashkent',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(d);
  } catch (e) {
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }
}

/**
 * Record a heartbeat ping from user's client
 * @param {Object} params
 * @param {number} params.userId
 * @param {boolean} params.isIdle
 * @param {string} [params.action] - e.g. 'deal_edit', 'call', 'task_done'
 * @param {string} [params.ipAddress]
 * @param {string} [params.device]
 * @param {Function} [params.broadcast] - WebSocket broadcaster
 */
async function recordHeartbeat({ userId, tenantId = null, isIdle = false, action = null, ipAddress = null, device = null, broadcast = null }) {
  if (!userId) return null;

  const today = getTodayStr();
  const now = new Date();
  const nowTashkent = getTashkentHourAndMinutes(now);

  try {
    let session = null;
    if (prisma.userSessionLog && typeof prisma.userSessionLog.findUnique === 'function') {
      session = await prisma.userSessionLog.findUnique({
        where: { userId_date: { userId: Number(userId), date: today } }
      }).catch(() => null);
    }

    let previousStatus = session ? session.status : 'offline';
    // Bir nechta yorliq: yashirin yorliq "tanaffus" deydi, lekin boshqa
    // yorliqdan yaqinda aktiv signal kelgan bo'lsa — xodim ishlayapti
    if (isIdle && action !== 'unload' && session && session.lastActiveAt && (now.getTime() - new Date(session.lastActiveAt).getTime()) < ACTIVE_GRACE_MS) {
      isIdle = false;
    }
    if (isIdle && action === 'unload' && session && session.lastActiveAt && (now.getTime() - new Date(session.lastActiveAt).getTime()) < ACTIVE_GRACE_MS && session.status === 'active') {
      // Bitta yorliq yopildi — boshqasi hali aktiv bo'lishi mumkin: holatni o'zgartirmaymiz
      return session;
    }
    let newStatus = isIdle ? 'idle' : 'active';

    if (!session) {
      // First session creation of the day
      if (prisma.userSessionLog && typeof prisma.userSessionLog.create === 'function') {
        session = await prisma.userSessionLog.create({
          data: {
            userId: Number(userId),
            // Davomat va tahlil tenant bo'yicha ajratilishi uchun (ilgari
            // yozilmasdi — ustun standart qiymati 1 bo'lib qolardi)
            ...(tenantId ? { tenantId: Number(tenantId) } : {}),
            date: today,
            firstLogin: now,
            lastPing: now,
            lastActiveAt: isIdle ? null : now,
            // Birinchi signal — vaqt hali o'tmagan (ilgari 30 soniya "sovg'a" qilinardi)
            activeSeconds: 0,
            idleSeconds: 0,
            status: newStatus,
            totalActions: action ? 1 : 0,
            ipAddress: ipAddress || null,
            device: device || null
          }
        }).catch(async () => {
          try {
            await prisma.$executeRaw`
              INSERT INTO "user_session_logs" ("userId", "date", "firstLogin", "lastPing", "activeSeconds", "idleSeconds", "status", "totalActions", "ipAddress", "device", "createdAt", "updatedAt")
              VALUES (${Number(userId)}, ${today}, ${now}, ${now}, 0, 0, ${newStatus}, ${action ? 1 : 0}, ${ipAddress}, ${device}, ${now}, ${now})
              ON CONFLICT ("userId", "date") DO UPDATE SET "lastPing" = ${now}, "status" = ${newStatus}
            `;
            if (prisma.userSessionLog && typeof prisma.userSessionLog.findUnique === 'function') {
              return prisma.userSessionLog.findUnique({ where: { userId_date: { userId: Number(userId), date: today } } }).catch(() => null);
            }
            return null;
          } catch (e) {
            return null;
          }
        });
      }
    } else {
      // Calculate delta seconds since last ping (clamped between 1s and 120s to handle sleep/wake)
      const lastPingTime = new Date(session.lastPing).getTime();
      const elapsedMs = Math.max(0, now.getTime() - lastPingTime);
      let deltaSeconds = Math.min(120, Math.max(1, Math.round(elapsedMs / 1000)));

      // If gap was larger than 10 minutes, don't inflate time
      if (elapsedMs > 10 * 60 * 1000) {
        deltaSeconds = 30;
      }

      const activeIncrement = isIdle ? 0 : deltaSeconds;
      const idleIncrement = isIdle ? deltaSeconds : 0;
      const actionIncrement = action ? 1 : 0;

      const prevFirstLoginTashkent = getTashkentHourAndMinutes(session.firstLogin);

      // Agar oldingi firstLogin tunda (soat 08:00 dan oldin, masalan 00:50) bo'lgan bo'lsa va
      // hozir ertalabki ish vaqti (08:00 dan keyin) bo'lsa, xodimning haqiqiy ertalabki ish boshlash
      // vaqtini (firstLogin) hozirgi ertalabki vaqtga yangilaymiz!
      // Faqat ORADA UZILISH bo'lsa (tunda ochiq qolgan brauzer → ertalab
      // qaytib kelish). Uzluksiz ishlayotgan (masalan 07:40 da kelgan) xodimning
      // haqiqiy kelish vaqti 08:00 ga "siljib" ketmasin — davomat shunga tayanadi.
      const gapMs = now.getTime() - new Date(session.lastPing).getTime();
      const isMorningWorkTransition = prevFirstLoginTashkent.hour < 8 && nowTashkent.hour >= 8 && gapMs > 2 * 60 * 60 * 1000;
      // Kun "tanaffus" signali bilan boshlangan (yorliq fonda ochilgan) bo'lsa —
      // haqiqiy kelish vaqti birinchi AKTIV signal. Aktiv boshlangan kunda
      // kelish vaqti siljimaydi (davomat shunga tayanadi).
      const shouldUpdateFirstLogin = isMorningWorkTransition || (!isIdle && !session.lastActiveAt && Number(session.activeSeconds || 0) === 0);

      const updateData = {
        lastPing: now,
        ...(isIdle ? {} : { lastActiveAt: now }),
        status: newStatus,
        activeSeconds: { increment: activeIncrement },
        idleSeconds: { increment: idleIncrement },
        totalActions: { increment: actionIncrement },
        ipAddress: ipAddress || session.ipAddress,
        device: device || session.device
      };

      if (shouldUpdateFirstLogin) {
        updateData.firstLogin = now;
      }

      if (prisma.userSessionLog && typeof prisma.userSessionLog.update === 'function') {
        session = await prisma.userSessionLog.update({
          where: { id: session.id },
          data: updateData
        }).catch(async () => {
          try {
            if (shouldUpdateFirstLogin) {
              await prisma.$executeRaw`
                UPDATE "user_session_logs"
                SET "lastPing" = ${now},
                    "firstLogin" = ${now},
                    "status" = ${newStatus},
                    "activeSeconds" = "activeSeconds" + ${activeIncrement},
                    "idleSeconds" = "idleSeconds" + ${idleIncrement},
                    "totalActions" = "totalActions" + ${actionIncrement},
                    "ipAddress" = COALESCE(${ipAddress}, "ipAddress"),
                    "device" = COALESCE(${device}, "device"),
                    "updatedAt" = ${now}
                WHERE "id" = ${session.id}
              `;
            } else {
              await prisma.$executeRaw`
                UPDATE "user_session_logs"
                SET "lastPing" = ${now},
                    "status" = ${newStatus},
                    "activeSeconds" = "activeSeconds" + ${activeIncrement},
                    "idleSeconds" = "idleSeconds" + ${idleIncrement},
                    "totalActions" = "totalActions" + ${actionIncrement},
                    "ipAddress" = COALESCE(${ipAddress}, "ipAddress"),
                    "device" = COALESCE(${device}, "device"),
                    "updatedAt" = ${now}
                WHERE "id" = ${session.id}
              `;
            }
            return {
              ...session,
              lastPing: now,
              firstLogin: shouldUpdateFirstLogin ? now : session.firstLogin,
              status: newStatus,
              activeSeconds: session.activeSeconds + activeIncrement,
              idleSeconds: session.idleSeconds + idleIncrement
            };
          } catch (e) {
            return session;
          }
        });
      }
    }

    // Broadcast if status transitioned
    if (broadcast && previousStatus !== newStatus) {
      broadcast({
        type: 'operator_presence_change',
        userId: Number(userId),
        tenantId,
        status: newStatus,
        timestamp: now.toISOString()
      });
    }

    return session;
  } catch (err) {
    console.error('[ActivityService Heartbeat Error]', err.message);
    return null;
  }
}

/**
 * Xodimlarning bugungi onlayn holati — FAQAT haqiqiy signallardan.
 */
// SECURITY: tenantId MAJBURIY — ilgari barcha kompaniyalarning xodimlari
// (ism, email, rol, onlayn vaqti) har qanday so'rovchiga qaytarilardi.
const OFFLINE_THRESHOLD_MS = 3.5 * 60 * 1000; // 3,5 daqiqa signal yo'q — offline

async function getLiveOperatorPresence(tenantId, { now = Date.now() } = {}) {
  if (!tenantId) throw new Error('getLiveOperatorPresence: tenantId majburiy');
  const today = getTodayStr();

  try {
    const managers = await prisma.user.findMany({
      where: { isActive: true, tenantId },
      select: { id: true, fullName: true, name: true, email: true, role: true, avatar: true },
      orderBy: [{ role: 'asc' }, { fullName: 'asc' }]
    });
    const sessionLogs = managers.length
      // Xodimlar ro'yxati shu korxonaniki — sessiyalar shu xodimlar bo'yicha
      // (eski yozuvlarda tenantId yozilmagan bo'lishi mumkin)
      ? await prisma.userSessionLog.findMany({ where: { date: today, userId: { in: managers.map(m => m.id) } } })
      : [];
    const sessionMap = new Map(sessionLogs.map(s => [Number(s.userId), s]));

    const summary = { totalActive: 0, totalIdle: 0, totalOffline: 0, totalOnlineSec: 0, date: today };
    const operators = managers.map((m) => {
      const sess = sessionMap.get(Number(m.id));
      const base = {
        id: m.id,
        name: m.fullName || m.name || (m.email || '').split('@')[0] || 'Xodim',
        role: m.role === 'admin' ? 'Administrator' : m.role === 'operator' ? 'Operator' : 'Menejer',
        avatar: m.avatar
      };
      if (!sess) {
        summary.totalOffline++;
        return {
          ...base, status: 'offline', notToday: true, statusText: 'Bugun kirmagan',
          firstLoginTime: null, lastSeen: null, onlineSec: 0, activeSec: 0, idleSec: 0, activeWorkRatio: 0, totalActions: 0
        };
      }
      const activeSec = Math.max(0, Number(sess.activeSeconds) || 0);
      const idleSec = Math.max(0, Number(sess.idleSeconds) || 0);
      const onlineSec = activeSec + idleSec;
      const fresh = (now - new Date(sess.lastPing).getTime()) <= OFFLINE_THRESHOLD_MS;
      const status = !fresh ? 'offline' : (sess.status === 'idle' ? 'idle' : 'active');
      if (status === 'active') summary.totalActive++;
      else if (status === 'idle') summary.totalIdle++;
      else summary.totalOffline++;
      summary.totalOnlineSec += onlineSec;
      return {
        ...base,
        status,
        notToday: false,
        statusText: status === 'active' ? 'Aktiv' : status === 'idle' ? 'Tanaffusda' : 'Offline',
        firstLoginTime: sess.firstLogin ? formatTimeHHMM(sess.firstLogin) : null,
        lastSeen: formatTimeHHMM(sess.lastPing),
        lastPing: sess.lastPing,
        onlineSec, activeSec, idleSec,
        activeWorkRatio: onlineSec ? Math.round((activeSec / onlineSec) * 100) : 0,
        totalActions: Number(sess.totalActions) || 0
      };
    });

    // Avval aktiv, keyin tanaffusda, keyin bugun ishlagan offline, oxirida kirmaganlar
    const weight = (o) => o.status === 'active' ? 4 : o.status === 'idle' ? 3 : o.notToday ? 1 : 2;
    operators.sort((a, b) => (weight(b) - weight(a)) || (b.onlineSec - a.onlineSec) || a.name.localeCompare(b.name));

    return { summary, operators };
  } catch (err) {
    console.error('[getLiveOperatorPresence Error]', err);
    return { summary: { totalActive: 0, totalIdle: 0, totalOffline: 0, totalOnlineSec: 0, date: today }, operators: [] };
  }
}

module.exports = {
  recordHeartbeat,
  getLiveOperatorPresence,
  getTodayStr,
  formatTimeHHMM
};
