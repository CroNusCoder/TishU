import { useSyncExternalStore } from "react";
import { isIos, isIosSafari, isStandalone } from "@/lib/platform";

type InstallPromptEvent = Event & { prompt: () => Promise<unknown> };

let promptEvent: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

// Chrome fires this once, early on, so it has to be caught before any screen renders.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  promptEvent = event as InstallPromptEvent;
  changed();
});
window.addEventListener("appinstalled", () => {
  promptEvent = null;
  changed();
});

export type InstallOption =
  { kind: "button"; install: () => void } | { kind: "ios-safari" } | { kind: "ios-other" } | null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How this device can install TishU, if it can and hasn't yet. */
export function useInstallOption(): InstallOption {
  const event = useSyncExternalStore(subscribe, () => promptEvent);
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone;
  if (isStandalone(matchMedia("(display-mode: standalone)").matches, iosStandalone)) return null;
  if (isIosSafari(navigator.userAgent, navigator.maxTouchPoints)) return { kind: "ios-safari" };
  if (isIos(navigator.userAgent, navigator.maxTouchPoints)) return { kind: "ios-other" };
  if (!event) return null;
  return {
    kind: "button",
    install: () => {
      void event.prompt();
      // A prompt can only be used once. Chrome fires the event again if they say no.
      promptEvent = null;
      changed();
    },
  };
}
