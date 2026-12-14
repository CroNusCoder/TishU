// Only the owner runs this: `pnpm admin:bootstrap --env <staging|production> --team "<name>"
// --timezone <IANA name> --email <owner's Google address>`.
//
// Creates the team and its owner in that environment. The owner then signs in with Google as that address.
// With --set-owner-email, points the existing team's first owner at a new address instead: the way back in if the
// owner can't use their Google account any more.
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBootstrap, ownerEmailStatements, parseBootstrapArgs } from "../src/db/bootstrap";

const args = parseBootstrapArgs(process.argv.slice(2));

// args.env is checked to be exactly staging or production. SQL here only ever uses single quotes.
const wrangler = (rest: string) =>
  execSync(`pnpm exec wrangler d1 execute DB --env ${args.env} --remote ${rest}`, {
    encoding: "utf8",
  });

function query<T>(sql: string): T[] {
  const output = JSON.parse(wrangler(`--json --command "${sql}"`)) as { results: T[] }[];
  return output[0]?.results ?? [];
}

function run(statements: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "tishu-bootstrap-"));
  try {
    const file = join(dir, "bootstrap.sql");
    writeFileSync(file, statements.join("\n"));
    wrangler(`--file="${file}"`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const now = Date.now();
const [existing] = query<{ id: string }>("SELECT id FROM teams ORDER BY id LIMIT 1");

if (existing && !args.setOwnerEmail) {
  throw new Error(
    `${args.env} already has a team. To change the owner's address, add --set-owner-email.`,
  );
}

if (existing) {
  const [owner] = query<{ id: string }>(
    `SELECT id FROM members WHERE team_id = '${existing.id}' AND role = 'owner' ORDER BY id LIMIT 1`,
  );
  if (!owner) throw new Error("That team has no owner.");
  run(ownerEmailStatements({ teamId: existing.id, ownerId: owner.id }, args.ownerEmail, now));
  console.log(`The owner signs in with Google as ${args.ownerEmail}.`);
} else {
  run(
    buildBootstrap({
      teamName: args.teamName,
      ownerName: args.ownerName,
      ownerEmail: args.ownerEmail,
      timeZone: args.timeZone,
      now,
    }),
  );
  console.log(
    `Team "${args.teamName}" created. The owner signs in with Google as ${args.ownerEmail}.`,
  );
}
