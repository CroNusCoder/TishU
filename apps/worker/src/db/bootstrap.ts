import {
  formatMemberCode,
  formatTeamCode,
  MEMBER_CODE_LENGTH,
  randomCode,
  slugFromName,
  taskPrefixFromSlug,
} from "@tishu/shared";
import { ulid } from "ulid";
import { hashMemberCode } from "../auth/member-codes";

const HOUR_MS = 60 * 60 * 1000;
const ADMIN_CODE_HOURS = 48;

type SqlValue = string | number | null;

export const literal = (value: SqlValue) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${value.replaceAll("'", "''")}'`;

export const insert = (table: string, row: Record<string, SqlValue>) =>
  `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")});`;

const fillRandom = (buffer: Uint8Array<ArrayBuffer>) => {
  crypto.getRandomValues(buffer);
};

const randomDigits = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => String(n % 10)).join("");

export function newAdminCode(code?: string) {
  return code ?? randomCode(MEMBER_CODE_LENGTH, fillRandom);
}

/** Statements that give an admin a fresh one-time code. Unused older codes stop working. */
export async function adminCodeStatements(
  ids: { teamId: string; adminId: string },
  pepper: string,
  now: number,
  code = newAdminCode(),
) {
  const statements = [
    `DELETE FROM member_codes WHERE member_id = ${literal(ids.adminId)} AND used_at IS NULL;`,
    insert("member_codes", {
      id: ulid(now),
      team_id: ids.teamId,
      member_id: ids.adminId,
      code_hash: await hashMemberCode(pepper, code),
      expires_at: now + ADMIN_CODE_HOURS * HOUR_MS,
      created_at: now,
    }),
  ];
  return { statements, memberCode: formatMemberCode(code) };
}

/** Creates a team and its first admin. The plain codes are only ever in the return value. */
export async function buildBootstrap(input: {
  teamName: string;
  adminName: string;
  pepper: string;
  now: number;
}) {
  const { teamName, adminName, pepper, now } = input;
  const teamId = ulid(now);
  const adminId = ulid(now);
  const teamCode = formatTeamCode(teamName, randomDigits());
  const slug = slugFromName(teamName);
  const adminCode = await adminCodeStatements({ teamId, adminId }, pepper, now);
  return {
    teamCode,
    memberCode: adminCode.memberCode,
    statements: [
      insert("teams", {
        id: teamId,
        name: teamName,
        slug,
        task_prefix: taskPrefixFromSlug(slug),
        team_code: teamCode,
        changed_at: now,
        interns_can_edit_prompts: 1,
        interns_can_assign: 0,
        created_at: now,
      }),
      insert("members", {
        id: adminId,
        team_id: teamId,
        name: adminName,
        role: "admin",
        status: "invited",
        created_at: now,
      }),
      ...adminCode.statements,
      insert("audit_log", {
        id: ulid(now),
        team_id: teamId,
        action: "team.bootstrapped",
        target: adminId,
        at: now,
      }),
    ],
  };
}

export type BootstrapArgs = {
  env: "staging" | "production";
  teamName: string;
  adminName: string;
  reissue: boolean;
};

/** Strict on purpose: this script writes to a remote database, so anything unexpected stops it. */
export function parseBootstrapArgs(argv: string[]): BootstrapArgs {
  const values = new Map<string, string>();
  let reissue = false;
  const args = argv.filter((arg) => arg !== "--");
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--reissue") {
      reissue = true;
    } else if (flag === "--env" || flag === "--team" || flag === "--admin") {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
      values.set(flag, value);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  const env = values.get("--env");
  if (env !== "staging" && env !== "production") {
    throw new Error("--env must be staging or production");
  }
  return {
    env,
    teamName: values.get("--team") ?? "Kovaan",
    adminName: values.get("--admin") ?? "Owner",
    reissue,
  };
}
