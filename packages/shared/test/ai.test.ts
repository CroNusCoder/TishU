import { describe, expect, it } from "vitest";
import {
  AI_FEATURES,
  AI_FEATURE_LABELS,
  AI_UNAVAILABLE_MESSAGES,
  AI_UNAVAILABLE_REASONS,
  formatUsd,
  updateAiRequestSchema,
} from "../src/index";

describe("AI words", () => {
  it("has a label for every feature and a message for every reason", () => {
    for (const feature of AI_FEATURES) expect(AI_FEATURE_LABELS[feature]).toBeTruthy();
    for (const reason of AI_UNAVAILABLE_REASONS)
      expect(AI_UNAVAILABLE_MESSAGES[reason]).toBeTruthy();
    expect(AI_UNAVAILABLE_MESSAGES.budget).toBe("AI budget used for this month");
  });

  it("formats money from millionths of a dollar", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(1_200)).toBe("<$0.01");
    expect(formatUsd(420_000)).toBe("$0.42");
    expect(formatUsd(12_000_000)).toBe("$12.00");
  });
});

describe("updateAiRequestSchema", () => {
  it("takes the switch, a budget in whole cents, or null for the default", () => {
    expect(updateAiRequestSchema.parse({ enabled: true })).toEqual({ enabled: true });
    expect(updateAiRequestSchema.parse({ monthlyBudgetUsd: 12.34 })).toEqual({
      monthlyBudgetUsd: 12.34,
    });
    expect(updateAiRequestSchema.parse({ monthlyBudgetUsd: null })).toEqual({
      monthlyBudgetUsd: null,
    });
  });

  it("refuses fractions of a cent, negatives, empty bodies and unknown fields", () => {
    for (const body of [
      { monthlyBudgetUsd: 1.234 },
      { monthlyBudgetUsd: -1 },
      { monthlyBudgetUsd: 1e9 },
      {},
      { enabled: true, model: "x" },
    ]) {
      expect(updateAiRequestSchema.safeParse(body).success).toBe(false);
    }
  });
});
