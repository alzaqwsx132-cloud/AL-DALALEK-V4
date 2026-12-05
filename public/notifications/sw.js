// A dedicated notification-only worker. No fetch interception, offline cache, push subscription or background polling.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const appUrl = new URL('../', self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => client.url.startsWith(appUrl));
    if (existing && 'focus' in existing) await existing.focus();
    else await self.clients.openWindow(appUrl);
  })());
});
