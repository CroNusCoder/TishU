import { describe, expect, it } from "vitest";
import {
  type BranchFacts,
  type BranchHealth,
  branchHealthSchema,
  health,
  HEALTH_RULES,
  healthText,
  NO_FACTS,
  rollUpHealth,
} from "../src/branch-health";

const NOW = Date.UTC(2026, 11, 14, 12);
const HOUR = 3_600_000;
const facts = (more: Partial<BranchFacts>): BranchFacts => ({
  ...NO_FACTS,
  lastActivityAt: NOW - HOUR,
  ...more,
});
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

describe("health: one project's own facts", () => {
  it("is grey with nothing open, even when it has been quiet for weeks", () => {
    expect(health(facts({ lastActivityAt: null }), NOW)).toEqual({
      level: "grey",
      reason: { kind: "nothing_open" },
    });
  });

  it("is green with open work that is moving", () => {
    expect(health(facts({ open: 3 }), NOW)).toEqual({
      level: "green",
      reason: { kind: "on_track", open: 3 },
    });
  });

  it("is red for a task overdue by more than 48 hours, ahead of everything else", () => {
    const got = health(
      facts({ open: 2, overdue: 2, longOverdue: 1, blocked: 1, lastActivityAt: null }),
      NOW,
    );
    expect(got).toEqual({ level: "red", reason: { kind: "long_overdue", count: 1 } });
  });

  it("is red for a blocked check-in that nobody has cleared, even with nothing open", () => {
    expect(health(facts({ blocked: 2 }), NOW)).toEqual({
      level: "red",
      reason: { kind: "blocked", count: 2 },
    });
  });

  it("is amber for any overdue task that isn't yet 48 hours late", () => {
    expect(health(facts({ open: 1, overdue: 1 }), NOW)).toEqual({
      level: "amber",
      reason: { kind: "overdue", count: 1 },
    });
  });

  it("is amber when open work has had no update, comment or check-in for more than 5 days", () => {
    const quietSince = NOW - HEALTH_RULES.quietMs - 1;
    expect(health(facts({ open: 1, lastActivityAt: quietSince }), NOW)).toEqual({
      level: "amber",
      reason: { kind: "quiet", lastActivityAt: quietSince },
    });
    expect(health(facts({ open: 1, lastActivityAt: null }), NOW).level).toBe("amber");
    // Exactly 5 days is still fine.
    expect(health(facts({ open: 1, lastActivityAt: NOW - HEALTH_RULES.quietMs }), NOW).level).toBe(
      "green",
    );
  });

  it("is amber when someone finishing within 7 days still has open tasks, naming the soonest", () => {
    const got = health(
      facts({
        open: 2,
        ending: [
          { name: "Rohit", endsOn: NOW + 5 * 24 * HOUR },
          { name: "Ananya", endsOn: NOW + 2 * 24 * HOUR },
        ],
      }),
      NOW,
    );
    expect(got).toEqual({
      level: "amber",
      reason: { kind: "ending", name: "Ananya", endsOn: NOW + 2 * 24 * HOUR },
    });
  });

  it("ignores someone finishing soon when nothing is open", () => {
    expect(health(facts({ ending: [{ name: "Rohit", endsOn: NOW + HOUR }] }), NOW).level).toBe(
      "grey",
    );
  });
});

describe("rollUpHealth: a parent shows the worst of itself and its children", () => {
  const child = (id: string, h: BranchHealth) => ({ id, name: id.toUpperCase(), health: h });
  const red: BranchHealth = {
    level: "red",
    reason: { kind: "blocked", count: 1 },
    from: null,
  };
  const amber: BranchHealth = { level: "amber", reason: { kind: "overdue", count: 2 }, from: null };
  const green: BranchHealth = {
    level: "green",
    reason: { kind: "on_track", open: 2 },
    from: null,
  };

  it("takes a worse child's reason and says where it comes from", () => {
    const got = rollUpHealth(
      health(facts({ open: 1 }), NOW),
      [child("a", amber), child("b", red)],
      3,
    );
    expect(got).toEqual({ ...red, from: { id: "b", name: "B" } });
  });

  it("keeps where a grandchild's reason came from", () => {
    const labs = rollUpHealth(health(NO_FACTS, NOW), [child("coding", red)], 0);
    const top = rollUpHealth(health(NO_FACTS, NOW), [child("labs", labs)], 0);
    expect(top.from).toEqual({ id: "coding", name: "CODING" });
  });

  it("keeps its own reason on a tie", () => {
    const own = health(facts({ open: 1, overdue: 1 }), NOW);
    expect(rollUpHealth(own, [child("a", amber)], 3)).toEqual({ ...own, from: null });
  });

  it("is green for the whole branch when the worst is green, counting all the open work", () => {
    expect(rollUpHealth(health(NO_FACTS, NOW), [child("a", green), child("b", green)], 4)).toEqual({
      level: "green",
      reason: { kind: "on_track", open: 4 },
      from: null,
    });
  });

  it("is grey when nothing is open anywhere", () => {
    const grey = { ...health(NO_FACTS, NOW), from: null };
    expect(rollUpHealth(health(NO_FACTS, NOW), [child("a", grey)], 0).level).toBe("grey");
  });
});

describe("healthText", () => {
  it("says why, and where for a reason further down", () => {
    expect(
      healthText(
        {
          level: "red",
          reason: { kind: "long_overdue", count: 2 },
          from: { id: "x", name: "Labs" },
        },
        day,
      ),
    ).toBe("Labs: 2 tasks are more than 2 days overdue.");
    expect(
      healthText({ level: "red", reason: { kind: "blocked", count: 1 }, from: null }, day),
    ).toBe("1 check-in says someone is blocked.");
    expect(
      healthText({ level: "amber", reason: { kind: "overdue", count: 1 }, from: null }, day),
    ).toBe("1 task is overdue.");
    expect(
      healthText(
        { level: "amber", reason: { kind: "quiet", lastActivityAt: null }, from: null },
        day,
      ),
    ).toBe("Open tasks with no update, comment or check-in for 5 days.");
    expect(
      healthText(
        { level: "amber", reason: { kind: "ending", name: "Rohit", endsOn: NOW }, from: null },
        day,
      ),
    ).toBe("Rohit finishes on 2026-12-14 and still has open tasks.");
    expect(
      healthText({ level: "green", reason: { kind: "on_track", open: 1 }, from: null }, day),
    ).toBe("1 open task, none overdue or stuck.");
    expect(healthText({ level: "grey", reason: { kind: "nothing_open" }, from: null }, day)).toBe(
      "Nothing open here.",
    );
  });

  it("parses what the API sends", () => {
    expect(
      branchHealthSchema.parse({ level: "grey", reason: { kind: "nothing_open" }, from: null }),
    ).toBeTruthy();
    expect(() =>
      branchHealthSchema.parse({ level: "pink", reason: { kind: "nothing_open" }, from: null }),
    ).toThrow();
  });
});
