import { formatTeamCode, normalizeEmail, slugFromName, taskPrefixFromSlug } from "@tishu/shared";
import { z } from "zod";
import { ulid } from "ulid";

type SqlValue = string | number | null;

export const literal = (value: SqlValue) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${value.replaceAll("'", "''")}'`;

export const insert = (table: string, row: Record<string, SqlValue>) =>
  `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")});`;

const randomDigits = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => String(n % 10)).join("");

/**
 * Creates a team and its owner, invited by their Google address. Nothing secret is made: the owner signs in with
 * Google as that address (step 1.06).
 */
export function buildBootstrap(input: {
  teamName: string;
  ownerName: string;
  ownerEmail: string;
  now: number;
}) {
  const { teamName, ownerName, now } = input;
  const teamId = ulid(now);
  const ownerId = ulid(now);
  const slug = slugFromName(teamName);
  return [
    insert("teams", {
      id: teamId,
      name: teamName,
      slug,
      task_prefix: taskPrefixFromSlug(slug),
      // Not shown or used any more; the column goes in step 1.06.
      team_code: formatTeamCode(teamName, randomDigits()),
      changed_at: now,
      interns_can_edit_prompts: 1,
      interns_can_assign: 0,
      created_at: now,
    }),
    insert("members", {
      id: ownerId,
      team_id: teamId,
      name: ownerName,
      email: normalizeEmail(input.ownerEmail),
      role: "owner",
      status: "invited",
      created_at: now,
    }),
    insert("audit_log", {
      id: ulid(now),
      team_id: teamId,
      action: "team.bootstrapped",
      target: ownerId,
      at: now,
    }),
  ];
}

/**
 * The way back in if the owner can't sign in with their Google account any more: points the team's first owner at a
 * new address, unlinks the old account and signs them out everywhere.
 */
export function ownerEmailStatements(
  ids: { teamId: string; ownerId: string },
  email: string,
  now: number,
) {
  const owner = literal(ids.ownerId);
  return [
    `UPDATE members SET email = ${literal(normalizeEmail(email))}, user_id = NULL, status = 'invited', status_before_revoke = NULL WHERE id = ${owner};`,
    `DELETE FROM sessions WHERE member_id = ${owner};`,
    `DELETE FROM pairing_codes WHERE member_id = ${owner};`,
    `DELETE FROM push_subscriptions WHERE member_id = ${owner};`,
    insert("audit_log", {
      id: ulid(now),
      team_id: ids.teamId,
      action: "owner.email_set",
      target: ids.ownerId,
      at: now,
    }),
  ];
}

export type BootstrapArgs = {
  env: "staging" | "production";
  teamName: string;
  ownerName: string;
  ownerEmail: string;
  setOwnerEmail: boolean;
};

const emailCheck = z.email();

/** Strict on purpose: this script writes to a remote database, so anything unexpected stops it. */
export function parseBootstrapArgs(argv: string[]): BootstrapArgs {
  const values = new Map<string, string>();
  let setOwnerEmail = false;
  const args = argv.filter((arg) => arg !== "--");
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--set-owner-email") {
      setOwnerEmail = true;
    } else if (flag === "--env" || flag === "--team" || flag === "--owner" || flag === "--email") {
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
  const email = values.get("--email");
  if (email === undefined || !emailCheck.safeParse(normalizeEmail(email)).success) {
    throw new Error("--email must be the owner's Google address");
  }
  return {
    env,
    teamName: values.get("--team") ?? "Kovaan",
    ownerName: values.get("--owner") ?? "Owner",
    ownerEmail: normalizeEmail(email),
    setOwnerEmail,
  };
}
