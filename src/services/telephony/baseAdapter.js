/**
 * Abstract Telephony Provider Adapter Interface
 * All concrete provider adapters (OnlinePBX, Zadarma, Asterisk, Generic, Mock) extend this class.
 * This guarantees SOLID design & Strategy Pattern compliance.
 */

class BaseTelephonyAdapter {
  constructor(name) {
    this.name = name || 'generic';
  }

  /**
   * Verify webhook signature if secret key is present.
   * @param {Object} req - Express request object
   * @param {String} secret - Shared secret key
   * @returns {Boolean}
   */
  verifyWebhookSignature(req, secret) {
    if (!secret) return true; // If secret is not set, skip check
    const crypto = require('crypto');
    // Sarlavha afzal; ?signature= faqat sarlavha yubora olmaydigan ATS'lar uchun
    const signature = req.headers['x-telephony-signature'] || req.headers['x-signature'] || req.query.signature;
    if (typeof signature !== 'string' || !signature) return false;
    const safeEq = (x, y) => { const a = Buffer.from(x), b = Buffer.from(y); return a.length === b.length && crypto.timingSafeEqual(a, b); };
    // 1) HMAC-SHA256(secret, xom tana) — haqiqiy imzo (tana o'zgartirilsa mos kelmaydi)
    if (req.rawBody && /^(sha256=)?[a-f0-9]{64}$/i.test(signature)) {
      const expected = crypto.createHmac('sha256', String(secret)).update(req.rawBody).digest('hex');
      if (safeEq(signature.replace(/^sha256=/i, '').toLowerCase(), expected)) return true;
    }
    // 2) Oddiy umumiy sir (eski ATS'lar) — doimiy vaqtli solishtirish
    return safeEq(signature, String(secret));
  }

  /**
   * Normalize incoming provider webhook payload into unified CRM Event Format.
   * Standard Internal Event Format:
   * {
   *   callId: 'call_123',
   *   event: 'incoming' | 'answered' | 'completed' | 'missed' | 'failed' | 'rejected',
   *   direction: 'incoming' | 'outgoing',
   *   fromNumber: '+998901234567',
   *   toNumber: '101',
   *   duration: 120,
   *   status: 'answered',
   *   recordingUrl: 'https://...',
   *   startedAt: Date,
   *   answeredAt: Date,
   *   endedAt: Date,
   *   raw: Object
   * }
   */
  normalizeWebhookPayload(body) {
    throw new Error(`normalizeWebhookPayload() must be implemented by subclass ${this.constructor.name}`);
  }

  /**
   * Trigger Outbound Call
   */
  async initiateCall({ fromExtension, toNumber, managerId }) {
    throw new Error(`initiateCall() must be implemented by subclass ${this.constructor.name}`);
  }

  /**
   * Hangup/Terminate Call
   */
  async hangupCall({ callId }) {
    throw new Error(`hangupCall() must be implemented by subclass ${this.constructor.name}`);
  }
}

module.exports = BaseTelephonyAdapter;
