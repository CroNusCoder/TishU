// Only the owner runs this: `pnpm admin:bootstrap --env <staging|production>`.
//
// Creates the team and first admin in that environment and prints the team code and a one-time admin code.
// With --reissue, gives the existing first admin a new code: the way back in if every admin device is lost.
//
// CODE_PEPPER must be in the environment, with the same value as that Worker's secret. Cloudflare can't show a secret
// again, so keep the value somewhere safe when you create it.
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminCodeStatements, buildBootstrap, parseBootstrapArgs } from "../src/db/bootstrap";

const args = parseBootstrapArgs(process.argv.slice(2));
const pepper = process.env.CODE_PEPPER;
if (!pepper) throw new Error("Set CODE_PEPPER to the value of this environment's Worker secret.");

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
const [existing] = query<{ id: string; team_code: string }>(
  "SELECT id, team_code FROM teams ORDER BY id LIMIT 1",
);

if (existing && !args.reissue) {
  throw new Error(`${args.env} already has a team. To issue a new admin code, add --reissue.`);
}

if (existing) {
  const [admin] = query<{ id: string }>(
    `SELECT id FROM members WHERE team_id = '${existing.id}' AND role = 'admin' ORDER BY id LIMIT 1`,
  );
  if (!admin) throw new Error("That team has no admin.");
  const { statements, memberCode } = await adminCodeStatements(
    { teamId: existing.id, adminId: admin.id },
    pepper,
    now,
  );
  run([
    `UPDATE members SET status = 'invited' WHERE id = '${admin.id}' AND status = 'revoked';`,
    ...statements,
  ]);
  console.log(
    `Team code:   ${existing.team_code}\nAdmin code:  ${memberCode}  (one use, 48 hours)`,
  );
} else {
  const { statements, teamCode, memberCode } = await buildBootstrap({
    teamName: args.teamName,
    adminName: args.adminName,
    pepper,
    now,
  });
  run(statements);
  console.log(`Team code:   ${teamCode}\nAdmin code:  ${memberCode}  (one use, 48 hours)`);
}
