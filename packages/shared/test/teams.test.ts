import { describe, expect, it } from "vitest";
import {
  createTeamRequestSchema,
  RESERVED_SLUGS,
  teamCreationMode,
  teamSlugSchema,
  taskPrefixSchema,
} from "../src";

describe("team creation mode", () => {
  it("is open only when set to exactly open", () => {
    expect(teamCreationMode("open")).toBe("open");
    expect(teamCreationMode("waitlist")).toBe("waitlist");
    expect(teamCreationMode(undefined)).toBe("waitlist");
    expect(teamCreationMode("Open")).toBe("waitlist");
    expect(teamCreationMode("")).toBe("waitlist");
  });
});

describe("createTeamRequestSchema", () => {
  const good = {
    name: "Kovai Labs",
    slug: "kovai-labs",
    timezone: "Asia/Kolkata",
    taskPrefix: "KOV",
  };

  it("accepts a team", () => {
    expect(createTeamRequestSchema.parse({ ...good, name: "  Kovai Labs " }).name).toBe(
      "Kovai Labs",
    );
  });

  it("refuses bad slugs, reserved slugs and odd prefixes", () => {
    for (const slug of ["ab", "Kovai", "kovai--labs", "-kovai", "kovai_labs", "a".repeat(41)]) {
      expect(teamSlugSchema.safeParse(slug).success).toBe(false);
    }
    for (const slug of RESERVED_SLUGS) expect(teamSlugSchema.safeParse(slug).success).toBe(false);
    for (const prefix of ["K", "kov", "KOVAI", "K1"]) {
      expect(taskPrefixSchema.safeParse(prefix).success).toBe(false);
    }
  });

  it("refuses unknown time zones and extra fields", () => {
    expect(createTeamRequestSchema.safeParse({ ...good, timezone: "Mars/Olympus" }).success).toBe(
      false,
    );
    expect(createTeamRequestSchema.safeParse({ ...good, role: "owner" }).success).toBe(false);
    expect(createTeamRequestSchema.safeParse({ ...good, name: "   " }).success).toBe(false);
  });
});
