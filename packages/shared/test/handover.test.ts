import { describe, expect, it } from "vitest";
import {
  handOverRequestSchema,
  inWrapUpWindow,
  MAX_HANDOVER_NOTE,
  peopleForAll,
  saveHandoverNoteRequestSchema,
  WRAP_UP_MS,
} from "../src";

const ID_A = "01JABCDEFGHJKMNPQRSTVWXYZ0";
const ID_B = "01JABCDEFGHJKMNPQRSTVWXYZ1";

describe("inWrapUpWindow", () => {
  const now = 1_800_000_000_000;
  it("is open for the last 7 days before the end date", () => {
    expect(inWrapUpWindow(now + WRAP_UP_MS, now)).toBe(true);
    expect(inWrapUpWindow(now + 1, now)).toBe(true);
  });
  it("is closed before then, after the end date, and with no end date", () => {
    expect(inWrapUpWindow(now + WRAP_UP_MS + 1, now)).toBe(false);
    expect(inWrapUpWindow(now, now)).toBe(false);
    expect(inWrapUpWindow(now - 1, now)).toBe(false);
    expect(inWrapUpWindow(null, now)).toBe(false);
  });
});

describe("peopleForAll", () => {
  const ana = { id: "a", name: "Ana" };
  const ben = { id: "b", name: "Ben" };
  const cy = { id: "c", name: "Cy" };
  it("keeps only people in every list, in the first list's order", () => {
    expect(
      peopleForAll([
        [cy, ana, ben],
        [ana, cy],
        [cy, ana],
      ]),
    ).toEqual([cy, ana]);
  });
  it("is empty with no lists or no overlap", () => {
    expect(peopleForAll([])).toEqual([]);
    expect(peopleForAll([[ana], [ben]])).toEqual([]);
  });
});

describe("request schemas", () => {
  it("takes a note up to the limit, trimmed", () => {
    expect(saveHandoverNoteRequestSchema.parse({ md: "  hi  " }).md).toBe("hi");
    expect(
      saveHandoverNoteRequestSchema.safeParse({ md: "x".repeat(MAX_HANDOVER_NOTE + 1) }).success,
    ).toBe(false);
    expect(saveHandoverNoteRequestSchema.safeParse({ md: "a", extra: 1 }).success).toBe(false);
  });
  it("defaults the lists and refuses the same item twice", () => {
    expect(handOverRequestSchema.parse({ action: "end" })).toEqual({
      action: "end",
      tasks: [],
      reviews: [],
      branches: [],
    });
    expect(
      handOverRequestSchema.safeParse({
        action: "revoke",
        tasks: [
          { taskId: ID_A, toId: ID_B },
          { taskId: ID_A, toId: ID_B },
        ],
      }).success,
    ).toBe(false);
    expect(
      handOverRequestSchema.safeParse({ action: "revoke", tasks: [{ taskId: ID_A, toId: ID_B }] })
        .success,
    ).toBe(true);
    expect(handOverRequestSchema.safeParse({ action: "delete" }).success).toBe(false);
  });
});
