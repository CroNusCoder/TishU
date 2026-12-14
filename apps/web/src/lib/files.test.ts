import { fileBadge, formatFileSize, isAllowedFileType, safeFilename } from "@tishu/shared";
import { describe, expect, it, vi } from "vitest";
import { fileTypeOf, openFile } from "./files";

describe("working out a file's type", () => {
  it("trusts an allowed type from the browser", () => {
    expect(fileTypeOf({ name: "a.png", type: "image/png" })).toBe("image/png");
  });

  it("falls back on the extension when the browser gives nothing or something odd", () => {
    expect(fileTypeOf({ name: "a.DOCX", type: "" })).toContain("wordprocessingml");
    expect(fileTypeOf({ name: "a.zip", type: "application/x-something" })).toBe("application/zip");
    expect(fileTypeOf({ name: "notes.txt", type: "" })).toBe("text/plain");
  });

  it("gives nothing for what isn't allowed", () => {
    expect(fileTypeOf({ name: "a.exe", type: "application/x-msdownload" })).toBe("");
    expect(fileTypeOf({ name: "page.html", type: "text/html" })).toBe("");
    expect(fileTypeOf({ name: "logo.svg", type: "image/svg+xml" })).toBe("");
  });
});

describe("shared file helpers", () => {
  it("formats sizes", () => {
    expect(formatFileSize(500)).toBe("500 B");
    expect(formatFileSize(240 * 1024)).toBe("240 KB");
    expect(formatFileSize(3.4 * 1024 * 1024)).toBe("3.4 MB");
  });

  it("picks a badge from the extension", () => {
    expect(fileBadge("a.pdf")).toBe("PDF");
    expect(fileBadge("a.docx")).toBe("DOCX");
    expect(fileBadge("noextension")).toBe("FILE");
    expect(fileBadge(".hidden")).toBe("FILE");
    expect(fileBadge("a.toolongext")).toBe("FILE");
  });

  it("never allows types that could run in a page", () => {
    for (const type of ["text/html", "image/svg+xml", "application/javascript"]) {
      expect(isAllowedFileType(type)).toBe(false);
    }
  });

  it("cleans names", () => {
    expect(safeFilename("../../x.txt")).toBe("x.txt");
    expect(safeFilename("  spaced.txt ")).toBe("spaced.txt");
    expect(safeFilename("\u0000")).toBe("file");
  });
});

describe("opening a file", () => {
  const link = { url: "https://files.example/f/1?e=1&s=x", expiresAt: 1 };

  function fakeWindow() {
    const tab = { opener: {} as unknown, location: { replace: vi.fn() }, close: vi.fn() };
    return {
      tab,
      win: { open: vi.fn(() => tab), location: { assign: vi.fn() } },
    };
  }

  it("an image opens in a new tab, cut off from this page", async () => {
    const { tab, win } = fakeWindow();
    await openFile({ id: "1", type: "image/png" }, win, () => Promise.resolve(link));
    expect(win.open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).toHaveBeenCalledWith(link.url);
    expect(win.location.assign).not.toHaveBeenCalled();
  });

  it("anything else downloads from this page, with no new tab", async () => {
    const { win } = fakeWindow();
    await openFile({ id: "1", type: "application/pdf" }, win, () => Promise.resolve(link));
    expect(win.open).not.toHaveBeenCalled();
    expect(win.location.assign).toHaveBeenCalledWith(link.url);
  });

  it("closes the empty tab if the link can't be had", async () => {
    const { tab, win } = fakeWindow();
    await expect(
      openFile({ id: "1", type: "image/jpeg" }, win, () => Promise.reject(new Error("503"))),
    ).rejects.toThrow("503");
    expect(tab.close).toHaveBeenCalled();
  });

  it("knows markdown by its extension", () => {
    expect(fileTypeOf({ name: "notes.md", type: "" })).toBe("text/markdown");
  });
});
