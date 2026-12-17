const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const { saveSubscription, sendPushToUser, vapidPublicKey } = require('../services/pushService');
const { sendServerError } = require('../utils/response');

router.use(protect);

// GET /api/push/public-key
router.get('/public-key', (req, res) => {
  res.json({ publicKey: vapidPublicKey });
});

// SECURITY: server bu endpoint'ga POST yuboradi (web-push). Ixtiyoriy URL
// qabul qilinsa — ichki tarmoqqa so'rov yuborish vositasi (SSRF) bo'lardi.
// Faqat brauzerlarning rasmiy push xizmatlari.
const PUSH_HOST_RE = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com)$/i;
function isAllowedPushEndpoint(endpoint) {
  try {
    const u = new URL(String(endpoint));
    return u.protocol === 'https:' && !u.port && PUSH_HOST_RE.test(u.hostname) && String(endpoint).length <= 1000;
  } catch (_) { return false; }
}

// POST /api/push/subscribe
router.post('/subscribe', async (req, res) => {
  try {
    const { subscription } = req.body;
    if (!subscription || !subscription.endpoint) {
      return res.status(400).json({ error: 'Subscription endpoint is required' });
    }
    if (!isAllowedPushEndpoint(subscription.endpoint)) {
      return res.status(400).json({ error: 'Push xizmati manzili qo\'llab-quvvatlanmaydi' });
    }

    const userAgent = req.headers['user-agent'] || 'Unknown Browser';
    await saveSubscription(req.userId, subscription, userAgent);

    res.json({ success: true, message: 'Web Push bildirishnomalar faollashtirildi' });
  } catch (err) {
    console.error('Push subscription error:', err);
    sendServerError(res, err);
  }
});

// POST /api/push/test
router.post('/test', async (req, res) => {
  try {
    const result = await sendPushToUser(req.userId, {
      title: '🔔 Selo CRM Test Bildirishnoma',
      body: 'Tabriklaymiz! Telefoningizda Web Push bildirishnomalar muvaffaqiyatli ishlamoqda.',
      url: '/'
    });
    res.json({ success: true, result });
  } catch (err) {
    sendServerError(res, err);
  }
});

module.exports = router;
