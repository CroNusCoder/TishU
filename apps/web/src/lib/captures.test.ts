import { describe, expect, it } from "vitest";
import { captureLine, isCaptureShortcut, pastedImages } from "./captures";

const item = (type: string, name = "image.png", kind = "file") => ({
  kind,
  type,
  getAsFile: () => new File(["x"], name, { type }),
});

describe("pastedImages", () => {
  const at = new Date("2026-12-14T09:30:00Z");

  it("takes pictures and names a bare screenshot", () => {
    const files = pastedImages([item("image/png"), item("image/jpeg", "image.jpg")], at);
    expect(files.map((f) => f.name)).toEqual([
      "Screenshot 2026-12-14 09.30.png",
      "Screenshot 2026-12-14 09.30 (2).jpeg",
    ]);
    expect(files[0]?.type).toBe("image/png");
  });

  it("keeps a real file name", () => {
    expect(pastedImages([item("image/png", "mockup.png")], at)[0]?.name).toBe("mockup.png");
  });

  it("ignores text and anything that isn't a picture", () => {
    expect(
      pastedImages(
        [
          item("text/plain", "", "string"),
          item("application/pdf", "a.pdf"),
          item("image/svg+xml", "a.svg"),
        ],
        at,
      ),
    ).toEqual([]);
  });
});

const key = (key: string, extra: Partial<Parameters<typeof isCaptureShortcut>[0]> = {}) => ({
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

describe("isCaptureShortcut", () => {
  it("is C on its own", () => {
    expect(isCaptureShortcut(key("c"))).toBe(true);
    expect(isCaptureShortcut(key("C"))).toBe(true);
  });

  it("leaves copy, other keys and held keys alone", () => {
    expect(isCaptureShortcut(key("c", { ctrlKey: true }))).toBe(false);
    expect(isCaptureShortcut(key("c", { metaKey: true }))).toBe(false);
    expect(isCaptureShortcut(key("c", { shiftKey: true }))).toBe(false);
    expect(isCaptureShortcut(key("c", { repeat: true }))).toBe(false);
    expect(isCaptureShortcut(key("x"))).toBe(false);
  });

  it("never fires while typing or in an open dialog", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(isCaptureShortcut(key("c", { target: { tagName } }))).toBe(false);
    }
    expect(
      isCaptureShortcut(key("c", { target: { tagName: "DIV", isContentEditable: true } })),
    ).toBe(false);
    expect(
      isCaptureShortcut(key("c", { target: { tagName: "BUTTON", closest: () => ({}) } })),
    ).toBe(false);
  });
});

describe("captureLine", () => {
  it("says what a draft holds", () => {
    const file = { id: "1", filename: "a.png", size: 1, type: "image/png", createdAt: 0 };
    expect(captureLine({ files: [], details: null })).toBe("");
    expect(captureLine({ files: [file], details: "x" })).toBe("1 picture · notes");
    expect(captureLine({ files: [file, file], details: null })).toBe("2 pictures");
  });
});
