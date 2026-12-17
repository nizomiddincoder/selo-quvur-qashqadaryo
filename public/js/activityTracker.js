/**
 * amoCRM-Grade Real-Time Client Activity & Inactivity Tracker
 * Tracks user mouse, keyboard, scrolling and page visibility.
 * Auto-detects breaks (idle state) after 3 minutes of inactivity.
 */
(function () {
  'use strict';

  const HEARTBEAT_INTERVAL_MS = 30 * 1000; // Send heartbeat every 30 seconds
  const IDLE_TIMEOUT_MS = 3 * 60 * 1000;    // 3 minutes without action = Idle/Break
  const MAX_IDLE_PING_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes without action = Stop background pings to avoid overnight ghost sessions

  let lastActivityTime = Date.now();
  let isIdle = false;
  let isSuspended = false;
  let heartbeatTimer = null;
  let idleCheckTimer = null;

  function resetActivity(event) {
    const wasIdle = isIdle;
    const wasSuspended = isSuspended;
    lastActivityTime = Date.now();
    isIdle = false;
    isSuspended = false;

    if (wasIdle || wasSuspended) {
      // User just returned from break / sleep! Send immediate ping to switch status back to active
      sendHeartbeat({ isIdle: false, action: 'user_active' });
    }
  }

  function checkIdleState() {
    const elapsed = Date.now() - lastActivityTime;
    const isDocumentHidden = document.hidden || document.visibilityState === 'hidden';

    if (elapsed >= MAX_IDLE_PING_TIMEOUT_MS) {
      isIdle = true;
      isSuspended = true;
      return;
    }

    if ((elapsed >= IDLE_TIMEOUT_MS || isDocumentHidden) && !isIdle) {
      isIdle = true;
      // Switched to Idle / Tanaffusda
      sendHeartbeat({ isIdle: true, action: 'idle_start' });
    }
  }

  async function sendHeartbeat(extraPayload = {}) {
    try {
      const payload = {
        isIdle,
        timestamp: new Date().toISOString(),
        ...extraPayload
      };

      await fetch('/api/activity/ping', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify(payload),
        keepalive: true
      });
    } catch (e) {
      // Ignore network errors silently
    }
  }

  // Hook global user interaction events (debounced / throttled)
  const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
  let throttleTimer = null;

  events.forEach(eventType => {
    window.addEventListener(eventType, () => {
      if (!throttleTimer) {
        throttleTimer = setTimeout(() => {
          resetActivity();
          throttleTimer = null;
        }, 1000);
      }
    }, { passive: true });
  });

  // Track tab visibility changes
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      checkIdleState();
    } else {
      resetActivity();
    }
  });

  // Track page unload
  window.addEventListener('beforeunload', () => {
    try {
      if (navigator.sendBeacon) {
        // sendBeacon sarlavha qo'ya olmaydi, shuning uchun CSRF tokeni
        // BODY ichida yuboriladi (middleware `_csrf` maydonini ham qabul
        // qiladi). Ilgari token umuman yuborilmasdi va bu so'rov 403 bilan
        // rad etilardi — natijada operator sahifani yopganda uning holati
        // "chiqdi" deb belgilanmay, boshliqning "Operatorlar faolligi"
        // ro'yxatida onlayn bo'lib qolaverardi.
        var _t = '';
        try {
          var _m = document.querySelector('meta[name="csrf-token"]');
          if (_m && _m.content) _t = _m.content;
          if (!_t) {
            var _c = document.cookie.split('; ').find(function (r) { return r.indexOf('XSRF-TOKEN=') === 0; });
            if (_c) _t = decodeURIComponent(_c.split('=')[1]);
          }
        } catch (e) {}
        var _body = JSON.stringify({ isIdle: true, action: 'unload', _csrf: _t });
        // Content-Type: application/json — aks holda server JSON'ni
        // o'qimaydi va token topilmagandek bo'ladi.
        navigator.sendBeacon('/api/activity/ping', new Blob([_body], { type: 'application/json' }));
      }
    } catch (e) {}
  });

  // Start intervals
  function startTracking() {
    // Initial heartbeat on page load
    sendHeartbeat({ isIdle: false, action: 'page_load' });

    heartbeatTimer = setInterval(() => {
      checkIdleState();
      // If user has been away/idle for > 15 minutes, do not send recurring idle pings all night
      if (isSuspended) return;
      sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);

    idleCheckTimer = setInterval(checkIdleState, 10 * 1000);
  }

  // Public helper to track business actions
  window.trackUserAction = function (actionName) {
    resetActivity();
    sendHeartbeat({ isIdle: false, action: actionName });
  };

  // Start when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startTracking);
  } else {
    startTracking();
  }
})();
