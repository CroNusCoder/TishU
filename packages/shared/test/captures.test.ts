import { describe, expect, it } from "vitest";
import {
  CAPTURE_TITLE_MAX,
  createCaptureRequestSchema,
  shareToCapture,
  updateCaptureRequestSchema,
} from "../src";

describe("shareToCapture", () => {
  it("keeps a page shared from Chrome on Android: the title, and the address that came in the text", () => {
    expect(
      shareToCapture({ title: "Pricing pages that work", text: "https://example.com/pricing" }),
    ).toEqual({ title: "Pricing pages that work", details: "https://example.com/pricing" });
  });

  it("takes the address from url when the app sends one", () => {
    expect(
      shareToCapture({ title: "Read later", text: "Worth a look", url: "https://example.com/a" }),
    ).toEqual({ title: "Read later", details: "Worth a look\n\nhttps://example.com/a" });
  });

  it("uses the first line of the text when there's no title", () => {
    expect(shareToCapture({ text: "Call the printer\nAsk about the invoice" })).toEqual({
      title: "Call the printer",
      details: "Ask about the invoice",
    });
  });

  it("uses the address as the title when that's all there is", () => {
    expect(shareToCapture({ url: "https://example.com/x" })).toEqual({
      title: "https://example.com/x",
      details: null,
    });
  });

  it("drops addresses that aren't web pages", () => {
    expect(shareToCapture({ title: "Hi", url: "javascript:alert(1)" })).toEqual({
      title: "Hi",
      details: null,
    });
  });

  it("shortens a long title and keeps it whole in the notes", () => {
    const long = "word ".repeat(80).trim();
    const out = shareToCapture({ title: long });
    expect(out.title.length).toBeLessThanOrEqual(CAPTURE_TITLE_MAX);
    expect(out.title.endsWith("…")).toBe(true);
    expect(out.details).toBe(long);
    expect(createCaptureRequestSchema.safeParse(out).success).toBe(true);
  });

  it("gives an empty title for an empty share, which the form asks the person to fill", () => {
    expect(shareToCapture({})).toEqual({ title: "", details: null });
  });
});

describe("capture requests", () => {
  it("need a title and trim it", () => {
    expect(createCaptureRequestSchema.safeParse({ title: "  " }).success).toBe(false);
    expect(createCaptureRequestSchema.parse({ title: " Fix the form " }).title).toBe(
      "Fix the form",
    );
  });

  it("need something to change", () => {
    expect(updateCaptureRequestSchema.safeParse({}).success).toBe(false);
    expect(updateCaptureRequestSchema.safeParse({ details: null }).success).toBe(true);
  });
});
