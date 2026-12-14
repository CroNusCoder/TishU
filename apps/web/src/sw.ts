/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core";
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { SHARE_PATH, stashShare } from "./lib/share";

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: { url: string; revision: string | null }[];
};

// A new version waits until the page says so ("Update available", step 2.01), so an open tab never runs old scripts
// under a new service worker. The very first install takes over at once: there is nothing older to clash with.
self.addEventListener("message", (event) => {
  if ((event.data as { type?: string } | null)?.type === "SKIP_WAITING") void self.skipWaiting();
});
clientsClaim();

// The app shell only: scripts, styles, fonts and icons. Nothing here touches /api, so API answers, which can hold private
// team data, are never stored. People use TishU on shared computers.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(
  new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/api\//] }),
);

// Step 3.09: another app shared to TishU. Keep what came, briefly, and open the capture box with it. The page deletes
// it as soon as it has read it. Anything that can't be read still opens the box, empty, rather than an error page.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.origin !== self.location.origin) return;
  if (url.pathname !== SHARE_PATH) return;
  event.respondWith(
    event.request
      .formData()
      .then((form) => stashShare(form, self.caches))
      .catch(() => SHARE_PATH)
      .then((location) => Response.redirect(new URL(location, self.location.origin).href, 303)),
  );
});

self.addEventListener("push", (event) => {
  const message = (event.data?.json() ?? {}) as {
    title?: string;
    body?: string | null;
    link?: string | null;
  };
  event.waitUntil(
    self.registration.showNotification(message.title ?? "TishU", {
      body: message.body ?? "",
      icon: "/icons/icon-192.png",
      data: { link: message.link ?? "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as { link?: string } | undefined;
  // Links are written by our own server, and only ever point inside the app.
  const link = data?.link?.startsWith("/") ? data.link : "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (windows) => {
      const open = windows[0];
      if (!open) {
        await self.clients.openWindow(link);
        return;
      }
      // Either of these can be refused, and neither should stop the link opening some other way.
      await open.focus().catch(() => undefined);
      await open.navigate(link).catch(() => self.clients.openWindow(link));
    }),
  );
});
