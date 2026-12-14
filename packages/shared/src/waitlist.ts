import { z } from "zod";
import { emailSchema } from "./members";

/** Team sizes a visitor picks on the landing page (step 1.18). TishU is built for 2 to 15 people. */
export const TEAM_SIZES = ["1", "2-5", "6-15", "16+"] as const;
export type TeamSize = (typeof TEAM_SIZES)[number];

export const TEAM_SIZE_LABELS: Record<TeamSize, string> = {
  "1": "Just me",
  "2-5": "2 to 5 people",
  "6-15": "6 to 15 people",
  "16+": "16 or more",
};

export const WAITLIST_NOTE_MAX = 500;

/**
 * A waitlist signup. `website` is the honeypot: the field is hidden from people, so only a form-filling bot sends
 * anything in it. It's accepted here so the bot gets the same answer as everyone else, and the Worker stores nothing.
 */
export const waitlistRequestSchema = z.strictObject({
  email: emailSchema,
  teamSize: z.enum(TEAM_SIZES),
  note: z.string().trim().max(WAITLIST_NOTE_MAX).optional(),
  website: z.string().max(500).optional(),
});
export type WaitlistRequest = z.input<typeof waitlistRequestSchema>;

/** The same answer whether the email was new, already there or caught by the honeypot, so nobody learns who's on it. */
export const waitlistResponseSchema = z.object({ ok: z.literal(true) });
export type WaitlistResponse = z.infer<typeof waitlistResponseSchema>;

/** One CSV line per signup, for `pnpm waitlist:export`. Quotes every field so commas and formula signs stay text. */
export function waitlistCsv(
  rows: { email: string; teamSize: string; note: string; createdAt: number }[],
): string {
  const cell = (value: string) => {
    // A spreadsheet runs a cell that starts with = + - @ as a formula: a leading quote keeps it text.
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const lines = rows.map((row) =>
    [row.email, row.teamSize, row.note, new Date(row.createdAt).toISOString()].map(cell).join(","),
  );
  return ["email,team_size,note,signed_up_at", ...lines].join("\r\n") + "\r\n";
}
