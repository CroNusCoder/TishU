// `pnpm db:seed`: loads sample data into the LOCAL D1 only.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildSeed, SEED_OWNER_EMAIL } from "../src/db/seed";

mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, buildSeed(Date.now()).join("\n"));
execSync(`pnpm exec wrangler d1 execute DB --local --file=${file}`, { stdio: "inherit" });

console.log(
  `\nSigned out? Open /signin locally and choose Continue with Google and use ${SEED_OWNER_EMAIL}.\n`,
);
