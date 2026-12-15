import { describe, expect, it } from "vitest";
import {
  addMonths,
  allNumbersInFacts,
  createUpdateRequestSchema,
  draftMonthlyUpdateRequestSchema,
  formatMonth,
  markdownToPlainText,
  monthDays,
  monthSchema,
  numbersIn,
  sectionsToMarkdown,
  sectionsToNotes,
  traceNumbers,
  type UpdateFact,
  updateFileName,
  factSourceSchema,
  numbersNotInFacts,
  recentMonths,
  updateOutline,
} from "../src";

const facts: UpdateFact[] = [
  {
    id: "f1",
    label: "Tasks approved in November 2026",
    value: 12,
    source: { label: "Shipped", path: "/shipped" },
  },
  {
    id: "f2",
    label: "Approved on the first hand-in, in per cent",
    value: 75,
    source: { label: "Shipped", path: "/shipped" },
  },
  {
    id: "f3",
    label: "Goal: Launch v2 of the app (on track), Q4 2026",
    value: 40,
    source: { label: "Goals", path: "/goals" },
  },
  {
    id: "f4",
    label: "Tasks due in November 2026 that missed their deadline",
    value: 3,
    source: { label: "Tasks", path: "/tasks" },
  },
  {
    id: "f5",
    label: "Tasks approved in Website",
    value: 1200,
    source: { label: "Map", path: "/map" },
  },
];

describe("numbersIn", () => {
  it("finds numbers as people write them, also next to letters", () => {
    expect(numbersIn("12 tasks, 1,200 rows, 3.5 days, 75% first time, Q4, v2")).toEqual([
      "12",
      "1,200",
      "3.5",
      "75",
      "4",
      "2",
    ]);
    expect(numbersIn("No numbers here.")).toEqual([]);
  });
});

describe("traceNumbers", () => {
  it("keeps sentences whose numbers are all in the facts, and says where each came from", () => {
    const result = traceNumbers(
      "We approved 12 tasks in November 2026, 75% of them first time. Website alone had 1,200.",
      facts,
    );
    expect(result.dropped).toBe(0);
    expect(result.text).toBe(
      "We approved 12 tasks in November 2026, 75% of them first time. Website alone had 1,200.",
    );
    expect(result.numbers).toEqual([
      { text: "12", factIds: ["f1"] },
      { text: "2026", factIds: ["f1", "f3", "f4"] },
      { text: "75", factIds: ["f2"] },
      { text: "1,200", factIds: ["f5"] },
    ]);
  });

  it("drops each sentence with a number that isn't in the facts, and counts them", () => {
    const result = traceNumbers(
      "We approved 12 tasks. Revenue grew 30% this month. The launch goal is at 40%.\n\n- Hired 9 interns.\n- Nothing slipped badly.",
      facts,
    );
    expect(result.text).toBe(
      "We approved 12 tasks. The launch goal is at 40%.\n\n- Nothing slipped badly.",
    );
    expect(result.dropped).toBe(2);
    expect(allNumbersInFacts(result.text, facts)).toBe(true);
  });

  it("checks every number, even inside words, and treats list numbers as markers", () => {
    expect(traceNumbers("Shipped Q1 work.", facts).dropped).toBe(1);
    expect(traceNumbers("Shipped Q4 work.", facts).dropped).toBe(0);
    expect(traceNumbers("1. We approved 12 tasks.\n2. 3 slipped.", facts).text).toBe(
      "1. We approved 12 tasks.\n2. 3 slipped.",
    );
  });

  it("drops everything numeric when there are no facts", () => {
    const result = traceNumbers("A quiet month. We shipped 4 things.", []);
    expect(result.text).toBe("A quiet month.");
    expect(result.dropped).toBe(1);
  });
});

describe("output", () => {
  const sections = [
    { heading: "Highlights", text: "We approved 12 tasks." },
    { heading: "Asks", text: "  " },
    { heading: "What is next", text: "The launch." },
  ];

  it("writes markdown with a heading per section, leaving out empty ones", () => {
    expect(sectionsToMarkdown(sections)).toBe(
      "## Highlights\n\nWe approved 12 tasks.\n\n## What is next\n\nThe launch.",
    );
  });

  it("writes a weekly review's notes as paragraphs with a bold lead-in", () => {
    expect(sectionsToNotes(sections)).toBe(
      "**Highlights.** We approved 12 tasks.\n\n**What is next.** The launch.",
    );
  });

  it("turns markdown into plain text", () => {
    expect(
      markdownToPlainText(
        "## Highlights\n\nWe **shipped** the *new* `login`.\n\n- One\n- See [the map](https://tishu.app/map)\n\n> Quote",
      ),
    ).toBe(
      "Highlights\n\nWe shipped the new login.\n\n• One\n• See the map (https://tishu.app/map)\n\nQuote",
    );
  });
});

describe("months", () => {
  it("parses, names and moves months", () => {
    expect(monthSchema.safeParse("2026-11").success).toBe(true);
    expect(monthSchema.safeParse("2026-13").success).toBe(false);
    expect(monthSchema.safeParse("2026-1").success).toBe(false);
    expect(formatMonth("2026-11")).toBe("November 2026");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(monthDays("2028-02")).toEqual({ first: "2028-02-01", last: "2028-02-29" });
    expect(monthDays("2026-12")).toEqual({ first: "2026-12-01", last: "2026-12-31" });
    expect(updateFileName("2026-11", "investor")).toBe("tishu-update-2026-11-investor.md");
  });

  it("validates requests", () => {
    expect(
      draftMonthlyUpdateRequestSchema.safeParse({ month: "2026-11", audience: "investor" }).success,
    ).toBe(true);
    expect(
      draftMonthlyUpdateRequestSchema.safeParse({ month: "2026-11", audience: "press" }).success,
    ).toBe(false);
    expect(
      createUpdateRequestSchema.safeParse({
        month: "2026-11",
        audience: "team",
        bodyMd: "x".repeat(20_001),
      }).success,
    ).toBe(false);
  });
});

describe("fact sources", () => {
  it("are paths inside the app, never another site", () => {
    for (const path of ["/shipped", "/tasks/01ABC", "/review/x_y-z"]) {
      expect(factSourceSchema.safeParse({ label: "x", path }).success).toBe(true);
    }
    for (const path of ["//evil.example", "https://evil.example", "/a/../b", "/a?b=1", "tasks"]) {
      expect(factSourceSchema.safeParse({ label: "x", path }).success, path).toBe(false);
    }
  });
});

describe("editor helpers", () => {
  const facts: UpdateFact[] = [
    {
      id: "f1",
      label: "Tasks approved in November 2026",
      value: 12,
      source: { label: "Shipped", path: "/shipped" },
    },
  ];
  it("points out numbers a hand edit added that aren't in the facts", () => {
    expect(
      numbersNotInFacts("We shipped 12 tasks in November 2026, up 30%. Then 30 more.", facts),
    ).toEqual(["30"]);
    expect(numbersNotInFacts("We shipped 12 tasks.", facts)).toEqual([]);
  });
  it("starts an outline with every heading and nothing under them", () => {
    expect(updateOutline()).toBe(
      "## Highlights\n\n\n## Progress on goals\n\n\n## What slipped and why\n\n\n## What is next\n\n\n## Asks\n\n",
    );
    expect(numbersIn(updateOutline())).toEqual([]);
  });
  it("lists the last twelve months, this one first, across a year", () => {
    expect(recentMonths("2027-02", 4)).toEqual(["2027-02", "2027-01", "2026-12", "2026-11"]);
    expect(recentMonths("2027-02")).toHaveLength(12);
  });
});
