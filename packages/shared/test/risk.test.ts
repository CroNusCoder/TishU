import { describe, expect, it } from "vitest";
import {
  RISK_RULES,
  awayWorkingDays,
  compareRisk,
  riskOf,
  riskReasonSchema,
  riskReasonText,
  type RiskFacts,
} from "../src/risk";

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 2, 10, 6, 0);

/** A task that is fine on every rule: started recently, half done, updated today. */
function facts(overrides: Partial<RiskFacts> = {}): RiskFacts {
  return {
    status: "doing",
    createdAt: NOW - 2 * DAY,
    dueAt: NOW + 2 * DAY,
    checklistDone: 1,
    checklistTotal: 2,
    lastActivityAt: NOW - 1000,
    awayDays: 0,
    history: { finished: 10, late: 0 },
    blocked: 0,
    sentBack: 0,
    ...overrides,
  };
}

const kinds = (f: RiskFacts) => riskOf(f, NOW).reasons.map((r) => r.kind);

describe("riskOf", () => {
  it("gives a healthy task no reasons and a score of 0", () => {
    expect(riskOf(facts(), NOW)).toEqual({ score: 0, reasons: [] });
  });

  describe("overdue", () => {
    it("scores 40 on the day it passes, and 5 more for each whole day after", () => {
      expect(riskOf(facts({ dueAt: NOW - 1000 }), NOW).reasons[0]).toEqual({
        kind: "overdue",
        days: 0,
        points: 40,
      });
      expect(riskOf(facts({ dueAt: NOW - 3 * DAY }), NOW).reasons[0]).toMatchObject({
        kind: "overdue",
        days: 3,
        points: 55,
      });
    });
    it("stops at 60", () => {
      expect(riskOf(facts({ dueAt: NOW - 30 * DAY }), NOW).reasons[0]?.points).toBe(
        RISK_RULES.overdueMax,
      );
    });
    it("replaces the behind rule once the deadline has passed", () => {
      expect(kinds(facts({ dueAt: NOW - DAY, checklistDone: 0 }))).toEqual(["overdue"]);
    });
  });

  describe("behind", () => {
    it("fires when the time gone runs ahead of the checklist by a quarter or more", () => {
      // 80% of the time gone, 0 of 4 done.
      const f = facts({
        createdAt: NOW - 8 * DAY,
        dueAt: NOW + 2 * DAY,
        checklistDone: 0,
        checklistTotal: 4,
      });
      expect(riskOf(f, NOW).reasons).toEqual([
        { kind: "behind", done: 0, timeUsed: 0.8, fromChecklist: true, points: 32 },
      ]);
    });
    it("stays quiet when the gap is under a quarter", () => {
      // 60% of the time gone, 2 of 5 done: a gap of 0.2.
      const f = facts({
        createdAt: NOW - 6 * DAY,
        dueAt: NOW + 4 * DAY,
        checklistDone: 2,
        checklistTotal: 5,
      });
      expect(kinds(f)).toEqual([]);
    });
    it("uses the status when there is no checklist", () => {
      const base = {
        createdAt: NOW - 8 * DAY,
        dueAt: NOW + 2 * DAY,
        checklistDone: 0,
        checklistTotal: 0,
      };
      expect(riskOf(facts({ ...base, status: "todo" }), NOW).reasons[0]).toMatchObject({
        kind: "behind",
        fromChecklist: false,
        points: 32,
      });
      // Doing: 0.8 − 0.5 = 0.3, so 12 points.
      expect(riskOf(facts({ ...base, status: "doing" }), NOW).reasons[0]).toMatchObject({
        points: 12,
      });
      // Handed in: nearly there, so not behind.
      expect(kinds(facts({ ...base, status: "submitted" }))).toEqual([]);
    });
    it("counts a deadline set before the task was made as all the time gone", () => {
      const g = facts({ createdAt: NOW + DAY, dueAt: NOW + 1000, checklistDone: 0 });
      expect(riskOf(g, NOW).reasons[0]).toMatchObject({ kind: "behind", timeUsed: 1 });
    });
  });

  describe("quiet", () => {
    it("starts on the third day with no activity, at 4 points a day", () => {
      expect(kinds(facts({ lastActivityAt: NOW - 2.9 * DAY }))).toEqual([]);
      expect(riskOf(facts({ lastActivityAt: NOW - 3 * DAY }), NOW).reasons).toEqual([
        { kind: "quiet", days: 3, points: 4 },
      ]);
      expect(riskOf(facts({ lastActivityAt: NOW - 5 * DAY }), NOW).reasons[0]?.points).toBe(12);
    });
    it("stops at 20", () => {
      expect(riskOf(facts({ lastActivityAt: NOW - 40 * DAY }), NOW).reasons[0]?.points).toBe(20);
    });
  });

  describe("away", () => {
    it("gives 8 points a working day away, to 25", () => {
      expect(riskOf(facts({ awayDays: 1 }), NOW).reasons).toEqual([
        { kind: "away", days: 1, points: 8 },
      ]);
      expect(riskOf(facts({ awayDays: 5 }), NOW).reasons[0]?.points).toBe(25);
    });
  });

  describe("late before", () => {
    it("needs at least 3 finished tasks", () => {
      expect(kinds(facts({ history: { finished: 2, late: 2 } }))).toEqual([]);
      expect(kinds(facts({ history: null }))).toEqual([]);
    });
    it("fires from 30% late, weighted by the rate", () => {
      expect(kinds(facts({ history: { finished: 10, late: 2 } }))).toEqual([]);
      expect(riskOf(facts({ history: { finished: 10, late: 3 } }), NOW).reasons).toEqual([
        { kind: "late_before", late: 3, finished: 10, points: 6 },
      ]);
      expect(riskOf(facts({ history: { finished: 4, late: 4 } }), NOW).reasons[0]?.points).toBe(20);
    });
  });

  describe("blocked", () => {
    it("adds 25 whatever the count", () => {
      expect(riskOf(facts({ blocked: 1 }), NOW).reasons).toEqual([
        { kind: "blocked", count: 1, points: 25 },
      ]);
      expect(riskOf(facts({ blocked: 3 }), NOW).score).toBe(25);
    });
  });

  describe("sent back", () => {
    it("gives 8 a round, to 20", () => {
      expect(riskOf(facts({ sentBack: 1 }), NOW).reasons).toEqual([
        { kind: "sent_back", rounds: 1, points: 8 },
      ]);
      expect(riskOf(facts({ sentBack: 4 }), NOW).score).toBe(20);
    });
  });

  it("adds the rules up, caps the score at 100, and lists the strongest reason first", () => {
    const f = facts({
      dueAt: NOW - 10 * DAY,
      lastActivityAt: NOW - 30 * DAY,
      awayDays: 4,
      history: { finished: 3, late: 3 },
      blocked: 1,
      sentBack: 3,
    });
    const { score, reasons } = riskOf(f, NOW);
    expect(score).toBe(100);
    expect(reasons.map((r) => [r.kind, r.points])).toEqual([
      ["overdue", 60],
      ["away", 25],
      ["blocked", 25],
      ["quiet", 20],
      ["late_before", 20],
      ["sent_back", 20],
    ]);
  });

  it("breaks a tie between reasons by the order the rules are listed in", () => {
    // Away 3 days = 24; blocked = 25; sent back 3 rounds = 20 → 24 < 25, so blocked comes first.
    const order = kinds(facts({ awayDays: 3, blocked: 1, sentBack: 3 }));
    expect(order).toEqual(["blocked", "away", "sent_back"]);
    // Equal points: quiet 20 (cap) and sent back 20 (cap): quiet is listed first.
    expect(kinds(facts({ lastActivityAt: NOW - 30 * DAY, sentBack: 5 }))).toEqual([
      "quiet",
      "sent_back",
    ]);
  });

  it("gives every reason a shape the API schema accepts", () => {
    const { reasons } = riskOf(
      facts({
        dueAt: NOW - DAY,
        lastActivityAt: NOW - 9 * DAY,
        awayDays: 1,
        history: { finished: 3, late: 1 },
        blocked: 2,
        sentBack: 1,
      }),
      NOW,
    );
    expect(reasons).toHaveLength(6);
    for (const reason of reasons) expect(riskReasonSchema.parse(reason)).toEqual(reason);
  });

  it("is the same for the same facts, whatever else is going on (no AI, no clock but `now`)", () => {
    const f = facts({ dueAt: NOW - DAY, blocked: 1 });
    expect(riskOf(f, NOW)).toEqual(riskOf({ ...f }, NOW));
  });
});

describe("compareRisk", () => {
  it("orders by score, then the nearest deadline, then the id", () => {
    const rows = [
      { id: "c", score: 40, dueAt: 5 },
      { id: "b", score: 40, dueAt: 5 },
      { id: "a", score: 40, dueAt: 9 },
      { id: "d", score: 80, dueAt: 9 },
    ];
    expect([...rows].sort(compareRisk).map((r) => r.id)).toEqual(["d", "b", "c", "a"]);
  });
});

describe("awayWorkingDays", () => {
  const spans = [{ fromDay: "2027-03-10", toDay: "2027-03-16", reason: "leave" as const }];
  it("counts only the team's working days in the window", () => {
    // 10 Mar 2027 is a Wednesday. Mon–Fri team: Wed, Thu, Fri, Mon, Tue = 5.
    expect(awayWorkingDays(spans, "2027-03-10", "2027-03-16", [1, 2, 3, 4, 5])).toBe(5);
    // A six-day week adds the Saturday.
    expect(awayWorkingDays(spans, "2027-03-10", "2027-03-16", [1, 2, 3, 4, 5, 6])).toBe(6);
  });
  it("only counts days up to the deadline", () => {
    expect(awayWorkingDays(spans, "2027-03-08", "2027-03-11", [1, 2, 3, 4, 5])).toBe(2);
  });
  it("is 0 when the deadline's day is before today", () => {
    expect(awayWorkingDays(spans, "2027-03-12", "2027-03-11", [1, 2, 3, 4, 5])).toBe(0);
  });
});

describe("riskReasonText", () => {
  it("says each reason in plain words", () => {
    expect(riskReasonText({ kind: "overdue", days: 0, points: 40 })).toBe(
      "Past its deadline today.",
    );
    expect(riskReasonText({ kind: "overdue", days: 1, points: 45 })).toBe(
      "1 day past its deadline.",
    );
    expect(
      riskReasonText({
        kind: "behind",
        done: 0.25,
        timeUsed: 0.8,
        fromChecklist: true,
        points: 22,
      }),
    ).toBe("25% of the checklist done with 80% of the time gone.");
    expect(
      riskReasonText({ kind: "behind", done: 0, timeUsed: 0.9, fromChecklist: false, points: 36 }),
    ).toBe("Not started or barely moving, with 90% of the time gone.");
    expect(riskReasonText({ kind: "quiet", days: 4, points: 8 })).toBe(
      "No update, comment or hand-in for 4 days.",
    );
    expect(riskReasonText({ kind: "away", days: 1, points: 8 })).toBe(
      "The person doing it is away 1 working day before the deadline.",
    );
    expect(riskReasonText({ kind: "late_before", late: 2, finished: 5, points: 8 })).toBe(
      "The person doing it finished 2 of their last 5 tasks late.",
    );
    expect(riskReasonText({ kind: "blocked", count: 2, points: 25 })).toBe(
      "2 check-ins on this branch say someone is blocked.",
    );
    expect(riskReasonText({ kind: "sent_back", rounds: 2, points: 16 })).toBe(
      "Sent back for changes 2 times.",
    );
  });
});
