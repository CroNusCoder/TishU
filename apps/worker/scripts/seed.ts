// `pnpm db:seed`: loads sample data into the LOCAL D1 only.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildSeedStatements } from "../src/db/seed.ts";

mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, buildSeedStatements(Date.now()).join("\n"));
execSync(`pnpm exec wrangler d1 execute DB --local --file=${file}`, { stdio: "inherit" });
