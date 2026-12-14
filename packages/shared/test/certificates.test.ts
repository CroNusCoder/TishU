import { describe, expect, it } from "vitest";
import {
  certificateSettingsFrom,
  DEFAULT_CERTIFICATE_SETTINGS,
  fillCertificateText,
  formatCertificateDay,
  handleSchema,
  issueCertificateRequestSchema,
  publicIdSchema,
  updateCertificateRequestSchema,
} from "../src";

const ULID = "01JF0000000000000000000000";

describe("certificate words", () => {
  it("fills the placeholders and leaves other braces alone", () => {
    expect(
      fillCertificateText("{name} was {role} at {team}, {from} to {to}. {other}", {
        name: "Asha Rao",
        role: "Intern",
        team: "Kovai Labs",
        from: "1 June 2026",
        to: "30 November 2026",
      }),
    ).toBe("Asha Rao was Intern at Kovai Labs, 1 June 2026 to 30 November 2026. {other}");
  });

  it("escapes markdown in people's own words so they can't restyle the text", () => {
    const text = fillCertificateText("**{name}**", {
      name: "*[click](https://x)*",
      role: "",
      team: "",
      from: "",
      to: "",
    });
    expect(text).toBe("**\\*\\[click\\](https://x)\\***");
  });

  it("falls back to the defaults for missing or broken settings", () => {
    expect(certificateSettingsFrom(undefined)).toEqual(DEFAULT_CERTIFICATE_SETTINGS);
    expect(certificateSettingsFrom({ signatoryName: "Partha", letterText: 42 })).toEqual(
      DEFAULT_CERTIFICATE_SETTINGS,
    );
    expect(certificateSettingsFrom({ signatoryName: "Partha" }).signatoryName).toBe("Partha");
  });

  it("writes days the way a certificate reads", () => {
    expect(formatCertificateDay("2026-12-01")).toBe("1 December 2026");
  });
});

describe("certificate requests", () => {
  const valid = {
    memberId: ULID,
    kind: "certificate",
    roleTitle: "Design intern",
    fromDay: "2026-06-01",
    toDay: "2026-11-30",
    summaryMd: "",
    taskIds: [],
  };

  it("takes a valid issue request", () => {
    expect(issueCertificateRequestSchema.safeParse(valid).success).toBe(true);
  });

  it("refuses an end before the start, repeated tasks, too many tasks and extra fields", () => {
    expect(issueCertificateRequestSchema.safeParse({ ...valid, toDay: "2026-05-31" }).success).toBe(
      false,
    );
    expect(
      issueCertificateRequestSchema.safeParse({ ...valid, taskIds: [ULID, ULID] }).success,
    ).toBe(false);
    expect(
      issueCertificateRequestSchema.safeParse({
        ...valid,
        taskIds: Array.from({ length: 11 }, (_, i) => `01JF${String(i).padStart(22, "0")}`),
      }).success,
    ).toBe(false);
    expect(
      issueCertificateRequestSchema.safeParse({ ...valid, publicId: "x".repeat(22) }).success,
    ).toBe(false);
    expect(issueCertificateRequestSchema.safeParse({ ...valid, roleTitle: " " }).success).toBe(
      false,
    );
  });

  it("needs something to change", () => {
    expect(updateCertificateRequestSchema.safeParse({}).success).toBe(false);
    expect(updateCertificateRequestSchema.safeParse({ hidden: true }).success).toBe(true);
  });
});

describe("public ids and handles", () => {
  it("takes only 22 base64url characters as a public id", () => {
    expect(publicIdSchema.safeParse("abcdefghijklmnopqrstuv").success).toBe(true);
    expect(publicIdSchema.safeParse("abcdefghijklmnopqrstu").success).toBe(false);
    expect(publicIdSchema.safeParse("abcdefghijklmnopqrst/v").success).toBe(false);
  });

  it("tidies and checks handles", () => {
    expect(handleSchema.parse("  Asha-Rao ")).toBe("asha-rao");
    for (const bad of ["ab", "-asha", "asha-", "as--ha", "asha rao", "a".repeat(41)]) {
      expect(handleSchema.safeParse(bad).success).toBe(false);
    }
  });
});
