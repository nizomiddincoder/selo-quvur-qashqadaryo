/**
 * Lid taymeri va "Ko'tarmadi" — brauzer va testlar uchun umumiy SOF mantiq.
 * (Server tomoni: src/services/dealSignals.js.) DOM'ga tegmaydi.
 *
 *   format(ms)                     → "45s" | "12 daq" | "3 soat" | "2 kun"
 *   colorClass(ms, running, cfg)   → "lt-green" | "lt-yellow" | "lt-red[ lt-pulse]"
 *   isNoAnswerStage(stage)         → bosqich "Ko'tarmadi"mi
 *   nextCallDefaults(nowMs)        → Toshkent vaqti bilan taklif {date, time, min}
 */
(function (root) {
  var TZ_MS = 5 * 60 * 60 * 1000; // Asia/Tashkent, UTC+5 (yozgi vaqt yo'q)

  function format(ms) {
    var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' daq';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' soat';
    return Math.floor(h / 24) + ' kun';
  }

  // cfg: { timer: { greenMin, redMin } } — Sozlamalardan; bo'lmasa 10/30
  function colorClass(ms, running, cfg) {
    var g = cfg && cfg.timer ? cfg.timer.greenMin : 10;
    var r = cfg && cfg.timer ? cfg.timer.redMin : 30;
    var min = (Number(ms) || 0) / 60000;
    if (min < g) return 'lt-green';
    if (min < r) return 'lt-yellow';
    return 'lt-red' + (running ? ' lt-pulse' : '');
  }

  function isNoAnswerStage(st) {
    if (!st) return false;
    if (st.kind) return st.kind === 'no_answer';
    return /ko'?tarmadi|kotarmadi|javob bermadi|no.?answer/i.test(String(st.name || ''));
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  // UTC ms → Toshkent bo'yicha qismlar
  function tashkentParts(ms) {
    var d = new Date(ms + TZ_MS);
    return { date: d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
  }

  // Keyingi qo'ng'iroq uchun taklif: +1 soat, 15 daqiqaga yuqoriga yaxlitlangan;
  // 19:00 dan keyin (yoki yarim tundan oshsa) — ertaga 10:00.
  function nextCallDefaults(nowMs) {
    var now = Number(nowMs) || Date.now();
    var today = tashkentParts(now);
    var tomorrow = tashkentParts(now + 24 * 3600000).date;
    if (today.hh >= 19) return { date: tomorrow, time: '10:00', min: today.date };
    var t = tashkentParts(now + 3600000);
    var q = Math.ceil(t.mm / 15) * 15;
    var hh = q === 60 ? t.hh + 1 : t.hh;
    var mm = q === 60 ? 0 : q;
    if (hh >= 24 || t.date !== today.date) return { date: tomorrow, time: '10:00', min: today.date };
    return { date: t.date, time: pad(hh) + ':' + pad(mm), min: today.date };
  }

  var api = { format: format, colorClass: colorClass, isNoAnswerStage: isNoAnswerStage, nextCallDefaults: nextCallDefaults, tashkentParts: tashkentParts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LeadSignals = api;
})(typeof window !== 'undefined' ? window : this);
