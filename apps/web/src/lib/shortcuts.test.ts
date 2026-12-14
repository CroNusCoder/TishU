import { describe, expect, it } from "vitest";
import { isCaptureShortcut } from "./captures";
import {
  isPaletteShortcut,
  type KeyLike,
  modifierLabel,
  plainKey,
  SEQUENCE_MS,
  shortcutList,
  shortcutReader,
} from "./shortcuts";

const press = (key: string, extra: Partial<KeyLike> = {}): KeyLike => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  repeat: false,
  target: { tagName: "BODY", closest: () => null },
  ...extra,
});
const field = (tagName: string) => ({ tagName, closest: () => null });
const inDialog = { tagName: "BUTTON", closest: (s: string) => (s === "dialog[open]" ? {} : null) };

describe("plain shortcuts", () => {
  it("never fire while typing in a field or with a dialog open", () => {
    for (const target of [
      field("INPUT"),
      field("textarea"),
      field("SELECT"),
      { isContentEditable: true },
      inDialog,
    ]) {
      expect(plainKey(press("n", { target }))).toBeNull();
      expect(isCaptureShortcut(press("c", { target }))).toBe(false);
    }
    expect(plainKey(press("n"))).toBe("n");
  });

  it("leave keys with Ctrl, ⌘ or Alt, held keys and handled keys alone", () => {
    expect(plainKey(press("n", { ctrlKey: true }))).toBeNull();
    expect(plainKey(press("n", { metaKey: true }))).toBeNull();
    expect(plainKey(press("n", { altKey: true }))).toBeNull();
    expect(plainKey(press("n", { repeat: true }))).toBeNull();
    expect(plainKey(press("n", { defaultPrevented: true }))).toBeNull();
    expect(plainKey(press("Enter"))).toBeNull();
  });

  it("take Shift only for ?", () => {
    expect(plainKey(press("?", { shiftKey: true }))).toBe("?");
    expect(plainKey(press("N", { shiftKey: true }))).toBeNull();
  });
});

describe("the palette's shortcut", () => {
  it("is Ctrl K or ⌘K, even while typing", () => {
    expect(isPaletteShortcut(press("k", { ctrlKey: true, target: field("INPUT") }))).toBe(true);
    expect(isPaletteShortcut(press("K", { metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(press("k"))).toBe(false);
    expect(isPaletteShortcut(press("k", { ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  it("is labelled for the keyboard in use", () => {
    expect(modifierLabel("MacIntel")).toBe("⌘");
    expect(modifierLabel("Win32")).toBe("Ctrl");
    expect(shortcutList("Ctrl")[0]).toEqual({
      keys: ["Ctrl", "K"],
      label: "Open the command palette",
    });
  });
});

describe("reading shortcuts", () => {
  it("maps single keys and G sequences", () => {
    const read = shortcutReader();
    expect(read("/", 0)).toBe("search");
    expect(read("n", 0)).toBe("newTask");
    expect(read("?", 0)).toBe("help");
    expect(read("g", 0)).toBeNull();
    expect(read("t", 100)).toBe("goTasks");
    expect(read("g", 200)).toBeNull();
    expect(read("m", 300)).toBe("goMap");
  });

  it("forgets G after a pause, or after a key that isn't part of a sequence", () => {
    const read = shortcutReader();
    read("g", 0);
    expect(read("t", SEQUENCE_MS + 1)).toBe(null);
    read("g", 5000);
    expect(read("x", 5001)).toBeNull();
    expect(read("t", 5002)).toBeNull();
  });

  it("leaves C to quick capture, and lists every shortcut it reads", () => {
    const read = shortcutReader();
    expect(read("c", 0)).toBeNull();
    const listed = shortcutList("⌘").map((s) => s.keys.join(" ").toLowerCase());
    for (const keys of ["/", "n", "?", "g h", "g t", "g m", "g l", "g p", "c"]) {
      expect(listed).toContain(keys);
    }
  });
});

describe("the shortcuts sheet", () => {
  it("leaves out capture and new task for people who can't use them", () => {
    const labels = shortcutList("Ctrl", { capture: false, newTask: false }).map((s) => s.label);
    expect(labels).not.toContain("Quick capture");
    expect(labels).not.toContain("New task");
    expect(labels).toContain("Go to Tasks");
  });
});
