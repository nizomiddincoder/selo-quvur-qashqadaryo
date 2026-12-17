// Selo CRM — Enterprise Service Worker for Mobile & Desktop Web Push Notifications

// ── OFFLAYN KESH ──────────────────────────────────────────────
// Telefonda ilova sifatida o'rnatish (Chrome "Add to Home screen"
// so'rovi) uchun service worker'da fetch hodisasi bo'lishi shart.
// Shuning uchun quyidagi strategiya:
//   • /css, /js, /img, /audio — network-first, keshga zaxira.
//     Tarmoq bor paytda DOIM yangi fayl olinadi (eski keshlangan CSS
//     muammosi takrorlanmaydi), tarmoq yo'q paytda keshdan beriladi.
//   • Sahifalar (navigation) — keshlanmaydi. Ular foydalanuvchining
//     sessiyasiga bog'liq, bitta qurilmada bir nechta hisob ishlatilsa
//     boshqa odamning ma'lumoti ko'rinib qolmasligi uchun.
//     Tarmoq yo'q bo'lsa /offline.html ko'rsatiladi.
//   • /api/... va GET bo'lmagan so'rovlar — umuman tegilmaydi.
const CACHE = 'selo-static-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function(c) { return c.add(OFFLINE_URL); })
      .catch(function() { /* offline.html yo'q bo'lsa ham o'rnatish buzilmasin */ })
      .then(function() { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys()
      .then(function(keys) {
        return Promise.all(keys.map(function(k) {
          return k === CACHE ? null : caches.delete(k);
        }));
      })
      .then(function() { return self.clients.claim(); })
  );
});

function keshlanadimi(url) {
  // /audio keshlanmaydi — demo mp3 fayllar keshni behuda to'ldirardi
  return /^\/(css|js|img)\//.test(url.pathname) ||
         url.pathname === '/site.webmanifest' ||
         url.pathname === '/favicon.ico';
}

self.addEventListener('fetch', function(event) {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/uploads/')) return;

  if (keshlanadimi(url)) {
    // Kesh kaliti ?v=<versiya> parametrisiz — aks holda har deploy/restart
    // har fayldan yangi nusxa qo'shib, kesh cheksiz o'sardi (audit U-04).
    const keyUrl = new URL(req.url); keyUrl.search = '';
    const keyReq = new Request(keyUrl.toString(), { method: 'GET' });
    event.respondWith(
      fetch(req).then(function(res) {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then(function(c) { c.put(keyReq, copy); });
        }
        return res;
      }).catch(function() {
        return caches.match(keyReq).then(function(hit) {
          return hit || Response.error();
        });
      })
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(function() {
        return caches.match(OFFLINE_URL).then(function(hit) {
          return hit || new Response('Oflayn', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
      })
    );
  }
});

self.addEventListener('push', function(event) {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch (e) {
      data = { title: 'Selo CRM', body: event.data.text() };
    }
  }

  const title = data.title || 'Selo CRM Bildirishnomasi';
  const options = {
    body: data.body || 'Yangi xabar mavjud',
    icon: data.icon || '/img/android-chrome-192x192.png',
    badge: data.badge || '/img/favicon-32x32.png',
    vibrate: [200, 100, 200],
    data: {
      url: data.url || '/'
    },
    actions: [
      { action: 'open', title: 'Ko\'rish' },
      { action: 'close', title: 'Yopish' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';

  if (event.action === 'close') return;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
