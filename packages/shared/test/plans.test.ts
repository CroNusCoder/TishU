import { describe, expect, it } from "vitest";
import { formatLimit, LIMIT_KEYS, nextPlan, PLAN_IDS, PLANS, planInForce } from "../src";

describe("plans", () => {
  const now = Date.UTC(2026, 11, 15);

  it("reads a stored plan, falling back to free when it's broken or has ended", () => {
    expect(planInForce("team", null, now)).toBe("team");
    expect(planInForce("team", now + 1, now)).toBe("team");
    expect(planInForce("team", now, now)).toBe("free");
    expect(planInForce("team", now - 1, now)).toBe("free");
    expect(planInForce("free", now - 1, now)).toBe("free");
    expect(planInForce("platinum", null, now)).toBe("free");
    expect(planInForce(null, null, now)).toBe("free");
  });

  it("each plan gives at least as much as the one before, on every limit", () => {
    for (let i = 1; i < PLAN_IDS.length; i += 1) {
      const smaller = PLANS[PLAN_IDS[i - 1] ?? "free"].limits;
      const bigger = PLANS[PLAN_IDS[i] ?? "free"].limits;
      for (const key of LIMIT_KEYS) expect(bigger[key]).toBeGreaterThanOrEqual(smaller[key]);
    }
    expect(nextPlan("free")).toBe("team");
    expect(nextPlan("team")).toBeNull();
  });

  it("says limits in plain words", () => {
    expect(formatLimit("storageBytes", 1024 ** 3)).toBe("1 GB");
    expect(formatLimit("storageBytes", 1.5 * 1024 ** 3)).toBe("1.5 GB");
    expect(formatLimit("storageBytes", 340 * 1024 * 1024)).toBe("340 MB");
    expect(formatLimit("storageBytes", 0)).toBe("0 MB");
    expect(formatLimit("aiMonthlyMicros", 420_000)).toBe("$0.42");
    expect(formatLimit("mapHistoryDays", 30)).toBe("30 days");
    expect(formatLimit("members", 5)).toBe("5");
  });
});
