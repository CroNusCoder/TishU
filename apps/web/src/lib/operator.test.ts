import type { OperatorAuditEntry, OperatorTeam } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { auditLine, formatMicros, planLine, teamNumbers, untilDay } from "./operator";

const team: OperatorTeam = {
  id: "01JTEAM0000000000000000000",
  name: "Kovaan",
  timezone: "Asia/Kolkata",
  createdAt: Date.UTC(2026, 0, 1),
  plan: "free",
  storedPlan: "free",
  planUntil: null,
  billingStatus: null,
  members: 6,
  guests: 1,
  lastActiveDay: "2026-12-14",
  storageBytes: 3 * 1024 * 1024,
  aiMonthMicros: 1_234_567,
  requests7d: null,
  suspendedAt: null,
  deletionDueAt: null,
};

describe("operator console words", () => {
  it("shows money from millionths of a dollar", () => {
    expect(formatMicros(0)).toBe("$0");
    expect(formatMicros(5)).toBe("<$0.01");
    expect(formatMicros(1_234_567)).toBe("$1.23");
  });

  it("names the plan, its last day in the team's own time zone, and a paid plan", () => {
    expect(planLine(team)).toBe("Free plan");
    // The grant runs to the end of 31 Jan 2027 in Kolkata: 18:30 UTC that day, plus one millisecond.
    const until = Date.UTC(2027, 0, 31, 18, 30);
    expect(planLine({ ...team, plan: "team", storedPlan: "team", planUntil: until })).toBe(
      "Team plan until Jan 31, 2027",
    );
    expect(planLine({ ...team, plan: "team", storedPlan: "team", billingStatus: "active" })).toBe(
      "Team plan (paid)",
    );
  });

  it("lists only numbers, with a dash where request counts aren't set up", () => {
    expect(teamNumbers(team)).toEqual([
      { label: "Members", value: "6" },
      { label: "Guests", value: "1" },
      { label: "Last active", value: "2026-12-14" },
      { label: "Storage", value: "3.0 MB" },
      { label: "AI this month", value: "$1.23" },
      { label: "Requests, 7 days", value: "—" },
    ]);
    expect(teamNumbers({ ...team, requests7d: 12_345 })[5]?.value).toBe("12,345");
  });

  it("writes a log line with the team and the reason", () => {
    const entry: OperatorAuditEntry = {
      id: "01JLINE",
      operatorEmail: "op@example.com",
      action: "team.suspended",
      teamId: team.id,
      target: team.id,
      detail: { reason: "Abuse report" },
      at: 0,
    };
    expect(auditLine(entry)).toBe(`Suspended a team · team ${team.id} · “Abuse report”`);
    expect(auditLine({ ...entry, action: "operator.signed_in", teamId: null, detail: null })).toBe(
      "Signed in",
    );
  });

  it("sends a last day only when it is a whole date", () => {
    expect(untilDay("2027-01-31")).toBe("2027-01-31");
    expect(untilDay("")).toBeNull();
  });
});
