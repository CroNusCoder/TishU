import { describe, expect, it } from "vitest";
import { contentMatchesType, isAllowedFileType } from "./files";

/** UTF-8 by hand: this package has no TextEncoder in its types. */
function utf8(text: string) {
  const out: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000)
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
  }
  return out;
}

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? utf8(part) : part)));

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = bytes("GIF89a", [1, 0, 1, 0]);
const WEBP = bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 ");
const PDF = bytes("%PDF-1.7\n");
const ZIP = bytes([0x50, 0x4b, 0x03, 0x04, 20, 0]);
const OLE = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]);
const TEXT = bytes("Ten questions on linked lists.\n");

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("the content must match the declared type", () => {
  it("accepts each type with its own signature", () => {
    const cases: [string, Uint8Array][] = [
      ["image/png", PNG],
      ["image/jpeg", JPEG],
      ["image/gif", GIF],
      ["image/webp", WEBP],
      ["application/pdf", PDF],
      ["application/zip", ZIP],
      [DOCX, ZIP],
      ["application/msword", OLE],
      ["application/vnd.ms-excel", OLE],
      ["text/plain", TEXT],
      ["text/csv", bytes("name,count\nAsha,3\n")],
      ["text/markdown", bytes("# Notes\n\n- one\n")],
    ];
    for (const [type, sample] of cases) {
      expect(contentMatchesType(type, sample, true), type).toBe(true);
    }
  });

  it("refuses a file that claims to be something it isn't", () => {
    expect(contentMatchesType("image/png", JPEG, true)).toBe(false);
    expect(contentMatchesType("application/pdf", PNG, true)).toBe(false);
    expect(contentMatchesType(DOCX, PDF, true)).toBe(false);
    expect(contentMatchesType("application/msword", ZIP, true)).toBe(false);
    expect(contentMatchesType("text/plain", PNG, true)).toBe(false);
    expect(contentMatchesType("text/plain", PDF, true)).toBe(false);
    expect(contentMatchesType("image/webp", bytes("RIFF", [0, 0, 0, 0], "WAVEfmt "), true)).toBe(
      false,
    );
  });

  it("refuses HTML, SVG and XML, however they are declared", () => {
    for (const markup of [
      "<!doctype html><script>alert(1)</script>",
      "<html><body>hi</body></html>",
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      '<?xml version="1.0"?><svg/>',
      "﻿  \n <script>x</script>",
    ]) {
      for (const type of ["text/plain", "text/markdown", "text/csv"]) {
        expect(contentMatchesType(type, bytes(markup), true), `${type}: ${markup}`).toBe(false);
      }
    }
    expect(isAllowedFileType("image/svg+xml")).toBe(false);
    expect(isAllowedFileType("text/html")).toBe(false);
  });

  it("text must be UTF-8 without NUL bytes, though a character cut at the end of the sample is fine", () => {
    expect(contentMatchesType("text/plain", bytes("abc", [0], "def"), true)).toBe(false);
    expect(contentMatchesType("text/plain", bytes([0xc3, 0x28]), true)).toBe(false);
    const cut = bytes("नमस्ते").subarray(0, 4);
    expect(contentMatchesType("text/plain", cut, false)).toBe(true);
    expect(contentMatchesType("text/plain", cut, true)).toBe(false);
  });

  it("refuses overlong forms, surrogates and values past U+10FFFF", () => {
    for (const bad of [
      [0xc0, 0xaf],
      [0xe0, 0x80, 0xaf],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xf8, 0x88, 0x80, 0x80, 0x80],
      [0x80],
    ]) {
      expect(contentMatchesType("text/plain", bytes("ok ", bad), true), String(bad)).toBe(false);
    }
    expect(contentMatchesType("text/plain", bytes("emoji 😀 and தமிழ்"), true)).toBe(true);
  });

  it("a byte-order mark or spaces before markup don't hide it", () => {
    expect(contentMatchesType("text/plain", bytes([0xef, 0xbb, 0xbf], " \n\t<html>"), true)).toBe(
      false,
    );
    expect(contentMatchesType("text/plain", bytes([0xef, 0xbb, 0xbf], "Notes"), true)).toBe(true);
  });

  it("an empty file or an unknown type is refused", () => {
    expect(contentMatchesType("text/plain", new Uint8Array(), true)).toBe(false);
    expect(contentMatchesType("application/x-msdownload", bytes("MZ"), true)).toBe(false);
  });
});
