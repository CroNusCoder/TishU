import type { PromptSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { firstTimeLabel, resultsLine, sortPrompts } from "./prompt-results";

const results = (over: Partial<Parameters<typeof resultsLine>[0]> = {}) => ({
  used: 6,
  approved: 4,
  firstTime: 3,
  medianRounds: 1.5,
  tooFew: false,
  ...over,
});

describe("prompt results in words", () => {
  it("reads as one line", () => {
    expect(resultsLine(results())).toBe(
      "Used in 6 tasks · 4 approved, 3 first time · usually 1.5 rounds",
    );
  });

  it("says when there are too few to judge, and when it's unused", () => {
    expect(
      resultsLine(results({ used: 1, approved: 1, firstTime: 1, medianRounds: 1, tooFew: true })),
    ).toBe("Used in 1 task · 1 approved, 1 first time · usually 1 round · too few to judge");
    expect(
      resultsLine(
        results({ used: 2, approved: 0, firstTime: 0, medianRounds: null, tooFew: true }),
      ),
    ).toBe("Used in 2 tasks · 0 approved, 0 first time · too few to judge");
    expect(
      resultsLine(
        results({ used: 0, approved: 0, firstTime: 0, medianRounds: null, tooFew: true }),
      ),
    ).toBe("Not used in a task yet");
  });

  it("labels the first-time rate as a percentage", () => {
    expect(firstTimeLabel(0.8)).toBe("80% approved first time");
    expect(firstTimeLabel(2 / 3)).toBe("67% approved first time");
    expect(firstTimeLabel(null)).toBeNull();
  });
});

describe("sorting the library", () => {
  const prompt = (title: string, firstTimeRate: number | null) =>
    ({ title, firstTimeRate }) as PromptSummary;
  const list = [
    prompt("A", null),
    prompt("B", 0.2),
    prompt("C", 0.9),
    prompt("D", 0.2),
    prompt("E", null),
  ];

  it("by title leaves the server's order", () => {
    expect(sortPrompts(list, "title").map((p) => p.title)).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("by first-time approval puts the best first and the unjudged last", () => {
    expect(sortPrompts(list, "firstTime").map((p) => p.title)).toEqual(["C", "B", "D", "A", "E"]);
  });
});
