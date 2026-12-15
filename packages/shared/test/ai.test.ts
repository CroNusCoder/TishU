import { describe, expect, it } from "vitest";
import {
  AI_FEATURES,
  AI_FEATURE_LABELS,
  AI_UNAVAILABLE_MESSAGES,
  AI_UNAVAILABLE_REASONS,
  formatUsd,
  explainRequestSchema,
  LANGUAGES,
  languageLabel,
  readTeamLanguages,
  teamLanguagesSchema,
  translateRequestSchema,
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

describe("team languages (step 4.03)", () => {
  it("reads what was stored, dropping unknown and repeated codes, and falls back to English and Hindi", () => {
    expect(readTeamLanguages(["ta", "xx", "ta", "en"])).toEqual(["ta", "en"]);
    expect(readTeamLanguages(null)).toEqual(["en", "hi"]);
    expect(readTeamLanguages(["xx"])).toEqual(["en", "hi"]);
  });

  it("an owner's list has one to ten known codes, none twice", () => {
    expect(teamLanguagesSchema.safeParse(["en"]).success).toBe(true);
    expect(teamLanguagesSchema.safeParse([]).success).toBe(false);
    expect(teamLanguagesSchema.safeParse(["en", "en"]).success).toBe(false);
    expect(teamLanguagesSchema.safeParse(["xx"]).success).toBe(false);
    expect(teamLanguagesSchema.safeParse(LANGUAGES.slice(0, 11).map((l) => l.code)).success).toBe(
      false,
    );
  });

  it("labels show the name in English and in its own script", () => {
    expect(languageLabel("hi")).toBe("Hindi (हिन्दी)");
    expect(languageLabel("en")).toBe("English");
  });

  it("a translation names a task or a guide and a language; nothing else is accepted", () => {
    expect(
      translateRequestSchema.safeParse({ target: { kind: "task", id: "x" }, language: "ta" })
        .success,
    ).toBe(true);
    expect(
      translateRequestSchema.safeParse({ target: { kind: "comment", id: "x" }, language: "ta" })
        .success,
    ).toBe(false);
    expect(
      explainRequestSchema.safeParse({ target: { kind: "guide", id: "x" }, text: "hi" }).success,
    ).toBe(false);
  });
});
