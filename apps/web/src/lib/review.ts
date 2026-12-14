import { formatZonedDateTime, submissionLinkSchema } from "@tishu/shared";

/** When a round was handed in or answered, in the team's days. */
export const formatRoundTime = (ms: number, timeZone: string) => formatZonedDateTime(ms, timeZone);

/** The links box: one link per line, blank lines skipped, repeats dropped. `bad` lists what the server would refuse. */
export function readLinks(text: string) {
  const lines = [...new Set(text.split(/\r?\n/).map((line) => line.trim()))].filter(Boolean);
  return {
    good: lines.filter((line) => submissionLinkSchema.safeParse(line).success),
    bad: lines.filter((line) => !submissionLinkSchema.safeParse(line).success),
  };
}
