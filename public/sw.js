self.addEventListener("push", (event) => {
  const d = event.data ? event.data.json() : { title: "Monitoring alert" };
  event.waitUntil(self.registration.showNotification(d.title, { body: d.body, tag: d.tag, renotify: true, icon: "/icon.svg", data: { url: d.url } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/dashboard", self.location.origin);
  if (url.origin === self.location.origin) event.waitUntil(self.clients.openWindow(url.href));
});
