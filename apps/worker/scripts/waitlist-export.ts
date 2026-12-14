// `pnpm waitlist:export --env <local|staging|production> [--output waitlist.csv]` (step 1.18).
//
// Reads the waitlist through Wrangler, so only someone signed in to the team's Cloudflare account can run it: there is
// no export route in the app. It only reads. The CSV holds people's emails: keep it off shared drives and delete it
// when you're done.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { waitlistCsv } from "@tishu/shared";
import { backupTarget } from "./lib/backup";
import { query } from "./lib/wrangler";

const { values } = parseArgs({
  options: { env: { type: "string" }, output: { type: "string" } },
});

const { database, flags } = backupTarget(values.env);
const rows = query<{ email: string; teamSize: string; note: string; createdAt: number }>(
  database,
  flags,
  "SELECT email, team_size AS teamSize, note, created_at AS createdAt FROM waitlist ORDER BY created_at",
);
const csv = waitlistCsv(rows);
if (values.output) {
  writeFileSync(values.output, csv, { mode: 0o600 });
  console.log(`Wrote ${rows.length} signups from ${values.env} to ${values.output}.`);
} else {
  process.stdout.write(csv);
}
