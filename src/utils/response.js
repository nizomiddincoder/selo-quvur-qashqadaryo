/**
 * Standard API Response Formatter for Enterprise SaaS
 */

function apiSuccess(res, data = null, meta = null, message = null, statusCode = 200) {
  const payload = {
    success: true,
    data
  };

  if (meta) payload.meta = meta;
  if (message) payload.message = message;
  if (res.req && res.req.id) payload.requestId = res.req.id;

  return res.status(statusCode).json(payload);
}

function apiError(res, message = 'An error occurred', statusCode = 500, errors = null, code = null) {
  const payload = {
    success: false,
    error: {
      message,
      statusCode
    }
  };

  if (code) payload.error.code = code;
  if (errors) payload.error.details = errors;
  if (res.req && res.req.id) payload.requestId = res.req.id;

  return res.status(statusCode).json(payload);
}

/**
 * Sends a 500 response for an unexpected server error without leaking raw
 * internal error text (stack traces, DB error strings, file paths, etc.) to
 * clients in production. Always logs the full error server-side first.
 *
 * @param {import('express').Response} res
 * @param {Error} err — the caught error
 * @param {string} [fallbackMessage] — Uzbek-language message shown to the
 *   client in production; in non-production the raw err.message is shown
 *   instead so developers can see what actually broke.
 */
function sendServerError(res, err, fallbackMessage = 'Ichki server xatosi') {
  console.error(err);
  const message = process.env.NODE_ENV === 'production' ? fallbackMessage : (err && err.message) || fallbackMessage;
  return res.status(500).json({ error: message, message });
}

module.exports = {
  apiSuccess,
  apiError,
  sendServerError
};
