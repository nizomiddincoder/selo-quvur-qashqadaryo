# Regressiya testlari: audit oldidagi kod (tag pre-audit-2026-10-05)

Buyruq: node tests/accessControl.test.js (eski kod nusxasida)

```
  ✅ [PASS] AC: operator A begona sdelkani ochmaydi (GET /api/deals/:id)
  ❌ [FAIL] AC-03: ?page=0.5 xatosi filtrsiz ro'yxat qaytarmaydi: ?page=0.5 B sdelkasini qaytardi
  ❌ [FAIL] AC-01: begona sdelkaga vazifa ilib "egallab bo'lmaydi": Expected values to be strictly equal:
  ❌ [FAIL] AC-01: stageId deals.change_stage ruxsatisiz rad etiladi: Expected values to be strictly equal:
  ❌ [FAIL] XSS: vazifa dueTime/priority erkin satr qabul qilinmaydi: Expected values to be strictly equal:
  ❌ [FAIL] AC-02: begona sdelka ichki resurslari (activity/installments/ai-insights): GET /api/deals/8/activity → 200
  ❌ [FAIL] F-18: begona vazifani o'qish/tahrirlash/o'chirish (IDOR): GET /api/tasks/7 → 200
  ❌ [FAIL] AC-04: kanban ?search= egalik filtrini olib tashlamaydi: B vazifasi qaytdi
  ❌ [FAIL] SEC-01: operator integratsiya sirlarini olmaydi: sir qaytdi
  ❌ [FAIL] SEC-01: admin ham sir QIYMATINI olmaydi (faqat has_ bayroq): The expression evaluated to a falsy value:
  ❌ [FAIL] AUTH-06: oxirgi admin o'zini pasaytira/o'chira olmaydi: Expected values to be strictly equal:
  ❌ [FAIL] AUTH-02/03: emergency endpoint'lar mavjud emas: Expected values to be strictly equal:
  ❌ [FAIL] WS-01: soxta session cookie bilan WebSocket ulanmaydi: code open
  ❌ [FAIL] CORS-01: prefiksli soxta domen CORS ruxsatini olmaydi: Expected values to be strictly equal:
Results: 1 passed, 13 failed.
```
