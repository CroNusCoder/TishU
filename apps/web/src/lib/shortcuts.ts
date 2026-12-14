/**
 * Step 3.10: keyboard shortcuts. Plain keys never fire while someone is typing in a field or has a dialog open; the
 * palette's Ctrl K / ⌘K works anywhere, as it does in most apps. These helpers are pure so they can be tested without
 * a browser.
 */

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  repeat: boolean;
  target: unknown;
}

/** Whether a key press is someone typing, or inside a dialog that has its own keys. */
export function isTypingTarget(target: unknown) {
  if (typeof target !== "object" || target === null) return false;
  const element = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (s: string) => unknown;
  };
  if (element.isContentEditable) return true;
  const tag = element.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(element.closest?.("dialog[open]"));
}

/** Ctrl K, or ⌘K on a Mac: open or close the palette. */
export const isPaletteShortcut = (event: KeyLike) =>
  !event.repeat &&
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "k";

/**
 * The key pressed, lower case, when it's a plain shortcut: no Ctrl, ⌘ or Alt, not held down, and not while typing.
 * Shift is allowed only for `?`, which needs it on most keyboards.
 */
export function plainKey(event: KeyLike): string | null {
  if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
    return null;
  }
  if (event.shiftKey && event.key !== "?") return null;
  if (isTypingTarget(event.target)) return null;
  return event.key.length === 1 ? event.key.toLowerCase() : null;
}

export type ShortcutAction =
  "search" | "newTask" | "help" | "goHome" | "goTasks" | "goMap" | "goLibrary" | "goTeam";

/** G and then a letter, within this long. */
export const SEQUENCE_MS = 1500;

const SINGLE: Record<string, ShortcutAction> = { "/": "search", n: "newTask", "?": "help" };
const AFTER_G: Record<string, ShortcutAction> = {
  h: "goHome",
  t: "goTasks",
  m: "goMap",
  l: "goLibrary",
  p: "goTeam",
};

/**
 * Turns plain keys into actions. `G` waits for a second key; anything else ends the wait. C is quick capture's
 * (step 3.09), handled where the capture box lives, so nothing here uses it.
 */
export function shortcutReader() {
  let waitingSince: number | null = null;
  return (key: string, now: number): ShortcutAction | null => {
    if (waitingSince !== null && now - waitingSince <= SEQUENCE_MS) {
      waitingSince = null;
      return AFTER_G[key] ?? null;
    }
    waitingSince = null;
    if (key === "g") {
      waitingSince = now;
      return null;
    }
    return SINGLE[key] ?? null;
  };
}

/**
 * What the "?" sheet lists, in order. `mod` is ⌘ on a Mac and Ctrl elsewhere. Capture and New task are left out for
 * people who can't use them.
 */
export function shortcutList(
  mod: string,
  can: { capture: boolean; newTask: boolean } = { capture: true, newTask: true },
) {
  return [
    { keys: [mod, "K"], label: "Open the command palette" },
    { keys: ["/"], label: "Search everything" },
    ...(can.capture ? [{ keys: ["C"], label: "Quick capture" }] : []),
    ...(can.newTask ? [{ keys: ["N"], label: "New task" }] : []),
    { keys: ["G", "H"], label: "Go to Home" },
    { keys: ["G", "T"], label: "Go to Tasks" },
    { keys: ["G", "M"], label: "Go to the map" },
    { keys: ["G", "L"], label: "Go to the Library" },
    { keys: ["G", "P"], label: "Go to the people on your team" },
    { keys: ["?"], label: "Show these shortcuts" },
    { keys: ["Esc"], label: "Close a box or the palette" },
  ];
}

/** ⌘ on Apple keyboards, Ctrl everywhere else. */
export const modifierLabel = (platform: string) =>
  /mac|iphone|ipad/i.test(platform) ? "⌘" : "Ctrl";
