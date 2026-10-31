import { useSyncExternalStore } from "react";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

// Keep the key in sync with public/theme-init.js.
const STORAGE_KEY = "tishu-theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return THEMES.find((t) => t === saved) ?? "system";
  } catch {
    return "system";
  }
}

function applyTheme(theme: Theme) {
  const isDark = theme === "dark" || (theme === "system" && darkQuery().matches);
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Private windows can block storage; the theme still applies until reload.
  }
  current = theme;
  applyTheme(theme);
  listeners.forEach((listener) => listener());
}

let current = readTheme();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onSystemChange = () => applyTheme(current);
  const query = darkQuery();
  query.addEventListener("change", onSystemChange);
  return () => {
    listeners.delete(listener);
    query.removeEventListener("change", onSystemChange);
  };
}

export function useTheme() {
  return useSyncExternalStore(subscribe, () => current);
}
