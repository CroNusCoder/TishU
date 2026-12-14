import { describe, expect, it } from "vitest";
import { waitlistCsv, waitlistRequestSchema } from "./waitlist";

describe("waitlistRequestSchema", () => {
  it("normalises the email and trims the note", () => {
    expect(
      waitlistRequestSchema.parse({ email: " Ana@Example.COM ", teamSize: "2-5", note: "  hi " }),
    ).toEqual({ email: "ana@example.com", teamSize: "2-5", note: "hi" });
  });

  it("refuses a bad email, an unknown size, a long note and extra fields", () => {
    const ok = { email: "a@b.co", teamSize: "6-15" };
    expect(waitlistRequestSchema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
    expect(waitlistRequestSchema.safeParse({ ...ok, teamSize: "100" }).success).toBe(false);
    expect(waitlistRequestSchema.safeParse({ ...ok, note: "x".repeat(501) }).success).toBe(false);
    expect(waitlistRequestSchema.safeParse({ ...ok, role: "owner" }).success).toBe(false);
  });
});

describe("waitlistCsv", () => {
  it("quotes every cell and keeps formulas as text", () => {
    const csv = waitlistCsv([
      { email: "a@b.co", teamSize: "2-5", note: 'Say "hi", please', createdAt: 0 },
      { email: "c@d.co", teamSize: "1", note: "=HYPERLINK(1)", createdAt: 86_400_000 },
    ]);
    expect(csv.split("\r\n")).toEqual([
      "email,team_size,note,signed_up_at",
      '"a@b.co","2-5","Say ""hi"", please","1970-01-01T00:00:00.000Z"',
      `"c@d.co","1","'=HYPERLINK(1)","1970-01-02T00:00:00.000Z"`,
      "",
    ]);
  });
});
