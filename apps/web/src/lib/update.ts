import { useSyncExternalStore } from "react";

/**
 * "Update available" (step 2.01). A new service worker waits instead of taking over an open tab, because the tab's
 * scripts belong to the old version and its lazy screens may no longer be on the server. Once one is waiting we say
 * so, and Reload hands over to it and reloads.
 */

type Container = Pick<ServiceWorkerContainer, "controller" | "addEventListener">;

let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();

function setWaiting(worker: ServiceWorker | null) {
  waiting = worker;
  for (const listener of listeners) listener();
}

/** Watches a registration for a new version. A first install, with no page controlled yet, is not an update. */
export function watchRegistration(registration: ServiceWorkerRegistration, container: Container) {
  if (registration.waiting && container.controller) setWaiting(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && container.controller) setWaiting(worker);
    });
  });
}

/** Lets the waiting version take over, then reloads once it has. */
export function applyUpdate(container: Container, reload: () => void = () => location.reload()) {
  const worker = waiting;
  if (!worker) return;
  container.addEventListener("controllerchange", () => reload(), { once: true });
  worker.postMessage({ type: "SKIP_WAITING" });
}

export function updateWaiting() {
  return waiting !== null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdateAvailable() {
  return useSyncExternalStore(subscribe, updateWaiting, () => false);
}

const HOUR = 60 * 60 * 1000;

/** Registers the service worker in production, and looks for a new version hourly and whenever the tab comes back. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").then((registration) => {
      watchRegistration(registration, navigator.serviceWorker);
      const check = () => void registration.update().catch(() => undefined);
      setInterval(check, HOUR);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check();
      });
    });
  });
}

/** Test only. */
export function resetUpdateState() {
  setWaiting(null);
}
