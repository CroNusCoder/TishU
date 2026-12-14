import { describe, expect, it } from "vitest";
import {
  createGuideRequestSchema,
  GUIDE_BODY_MAX_BYTES,
  setTaskGuidesRequestSchema,
  utf8Bytes,
} from "../src";

describe("guide sizes (step 1.12)", () => {
  it.each([
    ["", 0],
    ["abc", 3],
    ["é", 2],
    ["₹", 3],
    ["😀", 4],
    ["नमस्ते", 18],
  ])("counts %j as %i bytes of UTF-8", (text, bytes) => {
    expect(utf8Bytes(text)).toBe(bytes);
  });

  it("takes a body of exactly 100 KB and refuses one byte more", () => {
    const at = { projectId: null, title: "T", body: "a".repeat(GUIDE_BODY_MAX_BYTES) };
    expect(createGuideRequestSchema.safeParse(at).success).toBe(true);
    const over = { ...at, body: `${at.body}é`.slice(1) };
    expect(createGuideRequestSchema.safeParse(over).success).toBe(false);
  });

  it("picks at most 10 guides for a task", () => {
    const ids = Array.from({ length: 11 }, (_, i) => `01JGUIDE${String(i).padStart(18, "0")}`);
    expect(setTaskGuidesRequestSchema.safeParse({ guideIds: ids.slice(0, 10) }).success).toBe(true);
    expect(setTaskGuidesRequestSchema.safeParse({ guideIds: ids }).success).toBe(false);
  });
});
