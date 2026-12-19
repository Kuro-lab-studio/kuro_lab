const KURO_CACHE = 'kuro-shell-v3';

self.addEventListener('install', event => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('kuro-shell-') && key !== KURO_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; }
  catch (_) { payload = { body: event.data ? event.data.text() : '新しい通知があります' }; }
  if (payload.closeTag) {
    event.waitUntil(self.registration.getNotifications({ tag: String(payload.closeTag) })
      .then(notifications => notifications.forEach(notification => notification.close())));
    return;
  }
  const title = payload.title || 'KURO';
  const options = {
    body: payload.body || '新しいメッセージが届いたよ',
    icon: '/assets/brand/logo/kurolab_icon_maru_160.png?v=20261122forcefavicon3',
    badge: '/assets/brand/logo/kurolab_icon_maru_160.png?v=20261122forcefavicon3',
    tag: payload.tag || 'kuro-message',
    renotify: true,
    requireInteraction: String(payload.tag || '').startsWith('kuro-call-'),
    data: { url: payload.url || 'https://kurosns.cc.cd/' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const fallback = new URL('https://kurosns.cc.cd/');
    let targetUrl = fallback;
    try {
      const requested = new URL(event.notification.data?.url || fallback.href, self.location.origin);
      // Notifications may navigate only within the production KURO SNS origin.
      if (requested.origin === fallback.origin) {
        targetUrl = requested;
      }
      // Open the dedicated mobile KURO SNS frontend on phones and tablets.
      if (/Android|iPhone|iPad|iPod|Mobile/i.test(self.navigator?.userAgent || "") &&
          targetUrl.pathname === '/kurosns/') {
        targetUrl.pathname = '/kurosns/mobile/';
      }
    } catch (_) {}
    const target = targetUrl.href;
    const appPrefix = 'https://kurosns.cc.cd/';
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const appWindow = windows.find(client => client.url.startsWith(appPrefix) && 'focus' in client);
    if (appWindow) {
      await appWindow.focus();
      if ('navigate' in appWindow) await appWindow.navigate(target);
      return;
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
