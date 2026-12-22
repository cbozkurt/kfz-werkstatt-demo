// Nur für Benachrichtigungen, kein Zwischenspeicher.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(c => /#(?!start)/.test(c.url)) || cs[0];
    if (!c) return self.clients.openWindow('./#termine');
    c.postMessage('termine');
    return c.focus();
  }));
});
