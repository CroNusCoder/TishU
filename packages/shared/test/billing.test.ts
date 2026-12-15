import { describe, expect, it } from "vitest";
import {
  BILLING_GRACE_DAYS,
  billingLinkResponseSchema,
  billingResponseSchema,
  meResponseSchema,
} from "../src";

describe("billing", () => {
  it("only hands the page https links", () => {
    expect(
      billingLinkResponseSchema.safeParse({ url: "https://pay.example.com/pay" }).success,
    ).toBe(true);
    expect(billingLinkResponseSchema.safeParse({ url: "http://pay.example.com/pay" }).success).toBe(
      false,
    );
    expect(billingLinkResponseSchema.safeParse({ url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("reads the owner's billing view", () => {
    const view = billingResponseSchema.parse({
      enabled: true,
      mode: "test",
      status: "past_due",
      renewsAt: 1,
      cancelsAt: null,
      graceUntil: 2,
      canUpgrade: false,
      canManage: true,
    });
    expect(view.status).toBe("past_due");
    expect(BILLING_GRACE_DAYS).toBeGreaterThan(0);
  });

  it("reads a sign-in answer from a worker that predates the banner", () => {
    const me = meResponseSchema.parse({
      member: { id: "m", name: "A", role: "owner", endsOn: null },
      team: { name: "T", timezone: "Asia/Kolkata" },
      projects: [],
      actor: {
        settings: {
          membersCanEditPrompts: true,
          membersCanAssign: false,
          membersCanWriteGuides: false,
        },
        ownBranchIds: [],
      },
      preferences: {
        summary: true,
        taskDone: true,
        overdue: true,
        quietHours: { start: "22:00", end: "08:00" },
        preferredLanguage: null,
        emailSummary: true,
        emailReview: true,
      },
    });
    expect(me.billing).toBeNull();
  });
});
