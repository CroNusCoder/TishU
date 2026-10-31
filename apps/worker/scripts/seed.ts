// `pnpm db:seed`: loads sample data into the LOCAL D1 only, and prints a one-time code to join as the local admin.
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buildSeed } from "../src/db/seed";

const pepper = /^CODE_PEPPER=(.+)$/m.exec(readFileSync(".dev.vars", "utf8"))?.[1];
if (!pepper) throw new Error("No CODE_PEPPER in .dev.vars");

const { statements, adminCode, teamCode } = await buildSeed(Date.now(), pepper);

mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/seed.sql";
writeFileSync(file, statements.join("\n"));
execSync(`pnpm exec wrangler d1 execute DB --local --file=${file}`, { stdio: "inherit" });

// Playwright reads this to sign in. It's a local sample database, and .wrangler is gitignored.
writeFileSync(".wrangler/seed-admin-code.txt", adminCode);
console.log(`\nJoin locally at /join\n  Team code:   ${teamCode}\n  Admin code:  ${adminCode}\n`);
