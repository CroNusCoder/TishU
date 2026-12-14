// `pnpm db:seed`: loads sample data into the LOCAL D1 only.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildSeed, DEFAULT_SEED_NAMES, SEED_OWNER_EMAIL } from "../src/db/seed";

mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
// SEED_TEAM_NAME and SEED_OWNER_NAME swap in other made-up names, as the landing page screenshots do.
const names = {
  team: process.env.SEED_TEAM_NAME || DEFAULT_SEED_NAMES.team,
  owner: process.env.SEED_OWNER_NAME || DEFAULT_SEED_NAMES.owner,
};
writeFileSync(file, buildSeed(Date.now(), names).join("\n"));
execSync(`pnpm exec wrangler d1 execute DB --local --file=${file}`, { stdio: "inherit" });

console.log(
  `\nSigned out? Open /signin locally and choose Continue with Google and use ${SEED_OWNER_EMAIL}.\n`,
);
