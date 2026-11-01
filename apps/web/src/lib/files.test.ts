import { fileBadge, formatFileSize, isAllowedFileType, safeFilename } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { fileTypeOf } from "./files";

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
