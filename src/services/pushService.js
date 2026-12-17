const webPush = require('web-push');
const prisma = require('../config/database');

// Configure VAPID keys. No hardcoded fallback keypair: if the real keys are
// missing from env we generate an ephemeral one so push still works locally,
// but existing subscriptions won't survive a restart (expected in that case).
let vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
let vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;

if (!vapidPublicKey || !vapidPrivateKey) {
  console.warn('[Push] VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY not set — generating an ephemeral keypair for this process only.');
  const keys = webPush.generateVAPIDKeys();
  vapidPublicKey = keys.publicKey;
  vapidPrivateKey = keys.privateKey;
}

webPush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:admin@selo.uz',
  vapidPublicKey,
  vapidPrivateKey
);

// 1. Store push subscription for user
async function saveSubscription(userId, subscription, userAgent) {
  try {
    const endpoint = subscription.endpoint;
    const keysStr = JSON.stringify(subscription.keys || {});

    const existing = await prisma.pushSubscription.findUnique({ where: { endpoint } });
    if (existing) {
      return await prisma.pushSubscription.update({
        where: { endpoint },
        data: { userId: Number(userId), keys: keysStr, userAgent }
      });
    }

    return await prisma.pushSubscription.create({
      data: {
        endpoint,
        keys: keysStr,
        userId: Number(userId),
        userAgent
      }
    });
  } catch (err) {
    console.error('[Push Save Error]:', err.message);
    throw err;
  }
}

// 2. Send push notification to specific user
async function sendPushToUser(userId, notificationPayload) {
  try {
    const subs = await prisma.pushSubscription.findMany({
      where: { userId: Number(userId) }
    });

    if (subs.length === 0) return { count: 0 };

    const payload = JSON.stringify({
      title: notificationPayload.title || 'Selo CRM',
      body: notificationPayload.body || 'Yangi bildirishnoma',
      icon: notificationPayload.icon || '/img/android-chrome-192x192.png',
      badge: notificationPayload.badge || '/img/favicon-32x32.png',
      url: notificationPayload.url || '/',
      timestamp: Date.now()
    });

    let sent = 0;
    for (const sub of subs) {
      try {
        const pushSubscriptionObj = {
          endpoint: sub.endpoint,
          keys: JSON.parse(sub.keys)
        };
        await webPush.sendNotification(pushSubscriptionObj, payload);
        sent++;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          // Subscription expired or unsubscribed on phone/browser — remove stale entry
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        }
      }
    }

    return { count: sent };
  } catch (err) {
    console.error('[Push Send Error]:', err.message);
    return { count: 0, error: err.message };
  }
}

// 3. Send push notification to all users with role (e.g. 'admin' or 'manager')
async function sendPushToRole(role, notificationPayload, tenantId) {
  try {
    const users = await prisma.user.findMany({
      where: tenantId ? { role, tenantId } : { role },
      select: { id: true }
    });

    let totalSent = 0;
    for (const u of users) {
      const res = await sendPushToUser(u.id, notificationPayload);
      totalSent += res.count || 0;
    }
    return { count: totalSent };
  } catch (e) {
    return { count: 0 };
  }
}

// 4. Background Cron Runner for Callback Tasks (Qayta Aloqa Vaqti Kelganda Push Yuborish)
const notifiedTaskIds = new Set();

const reminderTimer = setInterval(async () => {
  try {
    const now = new Date();
    const tenMinsFromNow = new Date(now.getTime() + 10 * 60 * 1000);
    // dueDate alone can be just a calendar day (e.g. midnight) — the real
    // due instant is dueDate's day combined with the dueTime ("10:00")
    // field, which Prisma can't filter on directly. So we fetch a loose
    // window here and compute+filter the exact instant in JS below.
    // Without this, a task due "today at 10:00" was being treated as due
    // the moment its dueDate's raw timestamp passed (often midnight),
    // firing hours early and getting marked notified before the real time.
    const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const candidateTasks = await prisma.task.findMany({
      where: {
        completed: false,
        dueDate: { gte: windowStart, lte: tenMinsFromNow }
      },
      include: {
        // managerId — vazifa mas'ulsiz bo'lsa sdelka menejeriga push (ilgari tanlanmasdi, doim undefined)
        deal: { select: { id: true, productName: true, managerId: true, client: { select: { name: true, phone: true } } } },
        assignedTo: { select: { id: true, fullName: true } }
      },
      take: 200
    });

    const dueTasks = candidateTasks.filter(task => {
      let due = new Date(task.dueDate);
      if (task.dueTime && typeof task.dueTime === 'string' && task.dueTime.includes(':')) {
        const [h, m] = task.dueTime.split(':');
        due = new Date(due);
        due.setHours(Number(h) || 0, Number(m) || 0, 0, 0);
      }
      return due <= tenMinsFromNow;
    });

    for (const task of dueTasks) {
      if (notifiedTaskIds.has(task.id)) continue;
      notifiedTaskIds.add(task.id);

      const targetUserId = task.assignedToId || task.deal?.managerId;
      if (targetUserId) {
        const clientName = task.deal?.client?.name || task.deal?.productName || 'Mijoz';
        await sendPushToUser(targetUserId, {
          title: '⏰ Qayta Aloqa Vaqti Keldi!',
          body: `${clientName} bilan bog'lanish vaqti bo'ldi (${task.title || 'Qayta aloqa'})`,
          url: `/deals?dealId=${task.dealId || ''}`
        });
      }
    }

    // Keep memory clean
    if (notifiedTaskIds.size > 2000) {
      notifiedTaskIds.clear();
    }
  } catch (e) {
    // ignore cron errors
  }
}, 60 * 1000); // Check every 60 seconds
reminderTimer.unref(); // jarayon yopilishiga xalaqit bermasin (testlar, graceful shutdown)

module.exports = {
  saveSubscription,
  sendPushToUser,
  sendPushToRole,
  vapidPublicKey,
  stopReminderTimer: () => clearInterval(reminderTimer)
};
