import { describe, expect, it } from "vitest";
import {
  DECISION_EDIT_WINDOW_MS,
  decisionSearchText,
  editDecisionRequestSchema,
  formatDecisionDay,
  isDecisionEditable,
  recordDecisionRequestSchema,
} from "../src";

const ID = "01J00000000000000000000000";

describe("decisions", () => {
  it("can be corrected for exactly 24 hours", () => {
    const at = Date.UTC(2026, 11, 14, 10);
    expect(isDecisionEditable(at, at)).toBe(true);
    expect(isDecisionEditable(at, at + DECISION_EDIT_WINDOW_MS - 1)).toBe(true);
    expect(isDecisionEditable(at, at + DECISION_EDIT_WINDOW_MS)).toBe(false);
  });

  it("writes the day as people read it", () => {
    expect(formatDecisionDay("2026-12-14")).toBe("14 Dec 2026");
  });

  it("searches the title, the decision and why", () => {
    expect(decisionSearchText({ title: "Use D1", decisionMd: "We store in D1", whyMd: "" })).toBe(
      "Use D1 We store in D1",
    );
  });

  it("needs a title, the decision, who decided and a real day", () => {
    const good = {
      title: "Use D1",
      decisionMd: "We store everything in D1.",
      decidedBy: ID,
      decidedOn: "2026-12-14",
      projectId: null,
    };
    const parsed = recordDecisionRequestSchema.parse(good);
    expect(parsed).toMatchObject({ whyMd: "", taskId: null, supersedesId: null });
    expect(recordDecisionRequestSchema.safeParse({ ...good, title: "  " }).success).toBe(false);
    expect(recordDecisionRequestSchema.safeParse({ ...good, decisionMd: "" }).success).toBe(false);
    expect(
      recordDecisionRequestSchema.safeParse({ ...good, decidedOn: "2026-02-30" }).success,
    ).toBe(false);
    expect(recordDecisionRequestSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
  });

  it("never moves a decision or changes what it replaces once recorded", () => {
    const edit = {
      title: "Use D1",
      decisionMd: "We store everything in D1.",
      decidedBy: ID,
      decidedOn: "2026-12-14",
    };
    expect(editDecisionRequestSchema.safeParse(edit).success).toBe(true);
    expect(editDecisionRequestSchema.safeParse({ ...edit, projectId: ID }).success).toBe(false);
    expect(editDecisionRequestSchema.safeParse({ ...edit, supersedesId: ID }).success).toBe(false);
  });
});
