import { can, type ConnectorScope } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { loadAllowedProjectIds, loadOwnBranchIds } from "../auth/access";
import type { Db } from "../db/client";
import { connectorGrants, connectorTokens, members, teams } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import type { AuthContext } from "../types";

// Step 3.01: who a connector access token speaks for. The token is checked once per /mcp request; the tool calls that
// request makes run as that member, through the same routes, `can()` checks and team filters as the web app.

export const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const ACCESS_TOKEN_MS = HOUR_MS;
export const REFRESH_TOKEN_MS = 30 * DAY_MS;
/** A grant nobody has used for this long stops working, and Claude has to ask again. */
export const GRANT_IDLE_MS = 90 * DAY_MS;
/** `last_used_at` is written at most this often: a D1 write per tool call would be wasteful. */
const TOUCH_AFTER_MS = HOUR_MS;

type MemberRow = typeof members.$inferSelect;
type TeamRow = typeof teams.$inferSelect;

export type ConnectorCaller = {
  grantId: string;
  scopes: ConnectorScope[];
  member: MemberRow;
  team: TeamRow;
};

/**
 * Whether this member may still use a grant: an active member of its team, not past their end date, still signed in
 * with the same account, and still an owner or admin. Checked on every call, so a role change takes effect at once.
 */
export function mayUseConnector(member: MemberRow, now: number) {
  if (member.status !== "active" || member.userId === null) return false;
  if (member.endsOn !== null && member.endsOn <= now) return false;
  return can(
    {
      id: member.id,
      role: member.role,
      ownBranchIds: [],
      settings: {
        membersCanAssign: false,
        membersCanWriteGuides: false,
        membersCanEditPrompts: false,
      },
    },
    "use_connector",
  );
}

/** The access token's grant, member and team, or null if it is unknown, expired, revoked or no longer allowed. */
export async function findCaller(
  db: Db,
  token: string,
  now: number,
): Promise<ConnectorCaller | null> {
  const [row] = await db
    .select({ token: connectorTokens, grant: connectorGrants, member: members, team: teams })
    .from(connectorTokens)
    .innerJoin(connectorGrants, eq(connectorTokens.grantId, connectorGrants.id))
    .innerJoin(members, eq(connectorGrants.memberId, members.id))
    .innerJoin(teams, eq(connectorGrants.teamId, teams.id))
    .where(
      and(
        eq(connectorTokens.tokenHash, await sha256Hex(token)),
        eq(connectorTokens.kind, "access"),
        isNull(connectorGrants.revokedAt),
        eq(members.teamId, teams.id),
      ),
    );
  if (!row || row.token.expiresAt <= now) return null;
  if ((row.grant.lastUsedAt ?? row.grant.createdAt) + GRANT_IDLE_MS <= now) return null;
  if (!mayUseConnector(row.member, now)) return null;

  if (row.grant.lastUsedAt === null || now - row.grant.lastUsedAt >= TOUCH_AFTER_MS) {
    await db
      .update(connectorGrants)
      .set({ lastUsedAt: now })
      .where(eq(connectorGrants.id, row.grant.id));
  }
  return {
    grantId: row.grant.id,
    scopes: row.grant.scopes.filter((s): s is ConnectorScope => s === "read" || s === "write"),
    member: row.member,
    team: row.team,
  };
}

/** The request's auth context for a connector call. Nothing to query: the token check already loaded the rows. */
export function authForCaller(db: Db, caller: ConnectorCaller): AuthContext {
  const { member, team } = caller;
  let allowed: Promise<string[]> | undefined;
  let ownBranches: Promise<string[]> | undefined;
  return {
    // Not a row in `sessions`: it keys the per-session rate limit, so each grant gets its own.
    sessionId: `connector:${caller.grantId}`,
    userId: member.userId ?? "",
    signInMethodId: null,
    member,
    team,
    allowedProjectIds: () => (allowed ??= loadAllowedProjectIds(db, member, team.id)),
    ownBranchIds: () => (ownBranches ??= loadOwnBranchIds(db, member, team.id)),
    via: "claude",
  };
}
