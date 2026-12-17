const crypto = require('crypto');

/**
 * Enterprise Correlation ID Middleware
 * Assigns a unique X-Request-Id to each incoming HTTP request
 * and binds it to res headers and req object for tracing.
 *
 * SECURITY: mijoz yuborgan ID faqat [A-Za-z0-9_-]{8,64} bo'lsa qabul
 * qilinadi — aks holda loglar va error_logs'ga ixtiyoriy matn yozish
 * (log poisoning) mumkin edi.
 */
function requestIdMiddleware(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const reqId = (typeof incoming === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(incoming)) ? incoming : crypto.randomUUID();
  req.id = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
}

module.exports = requestIdMiddleware;
