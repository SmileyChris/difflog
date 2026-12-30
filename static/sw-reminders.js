// Service worker that shows reminders. Registered when someone turns them on.
// Older versions of the app registered this same file, so keep its name.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(clients.claim()));

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data?.json() ?? {};
  } catch {
    // Show the default text: browsers expect a notification for every push
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'Time for your next diff', {
      body: message.body || "See what's changed since your last one.",
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: 'difflog-reminder', // Replaces the previous one if it's still there
      renotify: true
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window' }).then(async (windows) => {
      const open = windows[0];
      if (!open) return clients.openWindow('/generate');
      await open.focus();
      return open.navigate('/generate');
    })
  );
});
