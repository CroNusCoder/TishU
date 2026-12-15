// Step 5.04. Only the operator runs this: `pnpm admin:grant-plan --env <staging|production> --team <id or slug>
// --plan <free|team> [--until YYYY-MM-DD]`.
//
// Puts one team on a plan by hand, for a team that pays some other way or is given a plan. --until is the last day
// the plan holds, on the team's own clock; without it the plan has no end. The change is in the team's audit log.
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { literal } from "../src/db/bootstrap";
import { grantPlanStatements, parseGrantPlanArgs } from "../src/db/plan-grant";

const args = parseGrantPlanArgs(process.argv.slice(2));

// args.env is checked to be exactly staging or production, and args.team to be letters, digits and dashes.
const wrangler = (rest: string) =>
  execSync(`pnpm exec wrangler d1 execute DB --env ${args.env} --remote ${rest}`, {
    encoding: "utf8",
  });

function query<T>(sql: string): T[] {
  const output = JSON.parse(wrangler(`--json --command "${sql}"`)) as { results: T[] }[];
  return output[0]?.results ?? [];
}

const key = literal(args.team);
const found = query<{ id: string; name: string; timezone: string }>(
  `SELECT id, name, timezone FROM teams WHERE id = ${key} OR slug = ${key} LIMIT 2`,
);
if (found.length !== 1 || !found[0]) {
  throw new Error(
    found.length === 0 ? "No team has that id or slug." : "More than one team matches.",
  );
}
const team = found[0];

const dir = mkdtempSync(join(tmpdir(), "tishu-grant-plan-"));
try {
  const file = join(dir, "grant-plan.sql");
  writeFileSync(file, grantPlanStatements(team, args.plan, args.until, Date.now()).join("\n"));
  wrangler(`--file="${file}"`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(
  `"${team.name}" is now on the ${args.plan} plan${args.until ? ` until the end of ${args.until}` : ""}.`,
);
