// `pnpm db:seed-scale`: step 5.09's synthetic teams, each 10 people with a year of work.
//
//   pnpm db:seed-scale --teams 3            loads 3 teams into the LOCAL D1
//   pnpm db:seed-scale --teams 300 --out f  writes 300 teams as SQL files (f-001.sql, f-002.sql, ...) and loads nothing
//
// The files are for the founder's staging run in docs/scale.md, applied there by hand with
// `wrangler d1 execute DB --env staging --remote --file=...`. This script never touches a remote database itself.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildScaleTeam } from "../src/db/scale-seed";

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const teams = Number(arg("teams") ?? "1");
const out = arg("out");
if (!Number.isInteger(teams) || teams < 1 || teams > 1000) {
  console.error("--teams takes a whole number from 1 to 1000.");
  process.exit(1);
}

// One file per 10 teams keeps each under D1's limits for a single import.
const PER_FILE = 10;
const now = Date.now();
const files: string[] = [];
for (let first = 0; first < teams; first += PER_FILE) {
  const lines: string[] = [];
  for (let index = first; index < Math.min(first + PER_FILE, teams); index += 1) {
    lines.push(...buildScaleTeam(index, now).statements);
  }
  const name = out
    ? `${out}-${String(files.length + 1).padStart(3, "0")}.sql`
    : `.wrangler/scale-${files.length + 1}.sql`;
  if (!out) mkdirSync(".wrangler", { recursive: true });
  writeFileSync(name, lines.join("\n"));
  files.push(name);
}

if (out) {
  console.log(
    `Wrote ${teams} teams to ${files.length} files: ${files[0]} to ${files[files.length - 1]}.`,
  );
} else {
  for (const file of files) {
    execSync(`pnpm exec wrangler d1 execute DB --local --file=${file}`, { stdio: "inherit" });
  }
  console.log(`Loaded ${teams} synthetic teams into the local database.`);
}
