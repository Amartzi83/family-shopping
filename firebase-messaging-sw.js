importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyDGP5nqOB39ENoeRIMpFo_B3Ya2RBE99sg",
  authDomain: "family-shopping-9f8a6.firebaseapp.com",
  databaseURL: "https://family-shopping-9f8a6-default-rtdb.firebaseio.com",
  projectId: "family-shopping-9f8a6",
  storageBucket: "family-shopping-9f8a6.firebasestorage.app",
  messagingSenderId: "7886163686",
  appId: "1:7886163686:web:544391dd14dac18b2ab527"
});

const messaging = firebase.messaging();

// Handle background push messages (app is closed/minimized)
messaging.onBackgroundMessage(payload => {
  // Messages with a notification payload are already shown by the Firebase SDK.
  // Showing them here too caused every reminder to appear twice.
  if (payload.notification) return;
  const n = (payload.webpush && payload.webpush.notification) || payload.notification || {};
  return self.registration.showNotification(n.title || 'תזכורת', {
    body:            n.body || '',
    icon:            n.icon || '/family-shopping/icon-192.png',
    badge:           n.icon || '/family-shopping/icon-192.png',
    requireInteraction: true,
    dir:             'rtl',
    lang:            'he',
    vibrate:         [200, 100, 200, 100, 200],
    tag:             n.tag  || 'cal-notif',
    data: { url: 'https://Amartzi83.github.io/family-shopping/calendar.html' }
  });
});

self.addEventListener('notificationclick', event => {
  // Notifications shown by the Firebase SDK handle their own click (fcmOptions.link)
  if (event.notification.data && event.notification.data.FCM_MSG) return;
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url)
    || 'https://Amartzi83.github.io/family-shopping/calendar.html';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if (c.url.includes('calendar') && 'focus' in c) return c.focus();
      }
      return clients.openWindow(url);
    })
  );
});

// ============================================
// Offline cache: the family app opens and the shopping list works with no reception.
// Pages: network first (4s), fall back to the saved copy. Firebase SDK/fonts/icons: saved copy first.
// ============================================
const OFFLINE_CACHE = 'family-offline-v3';
const OFFLINE_PAGES = ['./', './index.html', './home.html', './shopping.html', './calendar.html', './cars.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const OFFLINE_SDK = [
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-database-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-storage-compat.js'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(OFFLINE_CACHE).then(cache => Promise.all([
    ...OFFLINE_PAGES.map(u => cache.add(u).catch(() => {})),
    ...OFFLINE_SDK.map(u => fetch(u, { mode: 'no-cors' }).then(r => cache.put(u, r)).catch(() => {}))
  ])));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('family-offline-') && k !== OFFLINE_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(OFFLINE_CACHE);
      const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
      try {
        return await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
      } catch (e) {
        const hit = await cache.match(req, { ignoreSearch: true });
        if (hit) return hit;
        return net.catch(async () => (await cache.match('./index.html')) || Response.error());
      }
    })());
    return;
  }

  const isAsset = (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'))
    || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com'
    || (url.origin === self.location.origin && /\.(png|webmanifest)$/.test(url.pathname));
  if (isAsset) {
    event.respondWith(caches.open(OFFLINE_CACHE).then(async cache => {
      const hit = await cache.match(req, { ignoreVary: true });
      const net = fetch(req).then(r => { if (r.ok || r.type === 'opaque') cache.put(req, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});
