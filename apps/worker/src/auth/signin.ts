import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { auditLog, members, sessions, teams, users } from "../db/schema";
import { log } from "../lib/log";
import { describeError } from "../lib/http";
import { notifyAdmins, type Runtime } from "../notify";
import { startPlaybook } from "../templates";
import type { GoogleIdentity } from "./google";
import { newSession } from "./sessions";

type Member = typeof members.$inferSelect;
type Team = typeof teams.$inferSelect;

export type SignInResult =
  | {
      kind: "signed_in";
      userId: string;
      member: Member;
      team: Team;
      session: Awaited<ReturnType<typeof newSession>>;
      /** True when this sign-in linked at least one invitation: they see the welcome screen. */
      joined: boolean;
    }
  | { kind: "not_invited"; email: string; userId: string };

const isLive = (member: Member, now: number) =>
  member.status === "active" && (member.endsOn === null || member.endsOn > now);

/**
 * Verified Google identity → user → session, in one place, so the phone app's sign-in can use the same rules
 * (step 1.06).
 *
 * - The user is found by Google's `sub`, never by email: an address can change hands, `sub` can't.
 * - Every invitation for the verified address that no other account holds is linked to this user and made active.
 *   A membership already linked to a different account is left alone; an admin uses Reset sign-in to move it.
 * - With no active membership, nobody gets a session. Revoked and ended memberships don't count.
 * - The session opens the team they used last, if they're still active there, otherwise their oldest membership.
 */
export async function signInWithGoogle(
  runtime: Runtime,
  identity: GoogleIdentity,
  now: number,
  deviceName: string | null = null,
): Promise<SignInResult> {
  const { db } = runtime;
  const userId = await findOrCreateUser(db, identity, now);

  const invitations = await db
    .select()
    .from(members)
    .where(
      and(
        eq(members.email, identity.email),
        inArray(members.status, ["invited", "active"]),
        or(isNull(members.userId), eq(members.userId, userId)),
        or(isNull(members.endsOn), gt(members.endsOn, now)),
      ),
    );
  const toLink = invitations.filter((m) => m.userId === null || m.status === "invited");
  const linked = toLink.length > 0 ? await linkMemberships(db, userId, toLink, now) : [];
  for (const member of linked) {
    await notifyAdmins(
      runtime,
      { teamId: member.teamId, actorId: member.id },
      { kind: "joined", title: member.name, body: "joined the team", link: "/team" },
      now,
    );
  }

  const rows = await db
    .select({ member: members, team: teams })
    .from(members)
    .innerJoin(teams, eq(members.teamId, teams.id))
    .where(and(eq(members.userId, userId), eq(members.status, "active")))
    .orderBy(asc(members.createdAt), asc(members.id));
  const live = rows.filter((row) => isLive(row.member, now));
  if (live.length === 0) return { kind: "not_invited", email: identity.email, userId };

  // Step 2.09: a playbook picked when they were added starts on their first sign-in. A failure here never blocks
  // signing in; the playbook stays waiting for the next one.
  for (const { member } of live) {
    if (!member.playbookId) continue;
    try {
      await startPlaybook(runtime, member, now);
    } catch (error) {
      log.error("playbook_failed", {
        member: member.id,
        // The cause's kind only: a message can carry task or guide text (Gate C).
        cause: error instanceof Error ? describeError(error) : "unknown",
      });
    }
  }

  const [user] = await db
    .select({ currentTeamId: users.currentTeamId })
    .from(users)
    .where(eq(users.id, userId));
  const chosen = live.find((row) => row.team.id === user?.currentTeamId) ?? live[0];
  if (!chosen) return { kind: "not_invited", email: identity.email, userId };

  const session = await newSession(
    { userId, teamId: chosen.team.id, memberId: chosen.member.id },
    chosen.member.endsOn,
    now,
    deviceName,
  );
  await db.batch([
    db.insert(sessions).values(session.row),
    db.update(users).set({ currentTeamId: chosen.team.id }).where(eq(users.id, userId)),
  ]);

  return {
    kind: "signed_in",
    userId,
    member: chosen.member,
    team: chosen.team,
    session,
    joined: linked.length > 0,
  };
}

async function findOrCreateUser(db: Db, identity: GoogleIdentity, now: number) {
  const [existing] = await db.select().from(users).where(eq(users.googleSub, identity.sub));
  if (existing) {
    if (
      existing.email !== identity.email ||
      existing.name !== identity.name ||
      existing.avatarUrl !== identity.avatarUrl
    ) {
      await db
        .update(users)
        .set({ email: identity.email, name: identity.name, avatarUrl: identity.avatarUrl })
        .where(eq(users.id, existing.id));
    }
    return existing.id;
  }

  const id = ulid(now);
  // Two first sign-ins at once would both reach here; the unique index on google_sub keeps one, and the other reads it.
  await db
    .insert(users)
    .values({
      id,
      googleSub: identity.sub,
      email: identity.email,
      name: identity.name,
      avatarUrl: identity.avatarUrl,
      createdAt: now,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.googleSub, identity.sub));
  if (!row) throw new Error("User missing after insert");
  return row.id;
}

/**
 * Links the invitations and returns the ones this user actually got. The ownership check sits in the write itself, so
 * when a second account with the same address signs in at the same moment only one of them takes each membership; the
 * other gets nothing back, writes no audit row and tells no admin.
 */
async function linkMemberships(db: Db, userId: string, toLink: Member[], now: number) {
  const linked = await db
    .update(members)
    .set({ userId, status: "active" })
    .where(
      and(
        inArray(
          members.id,
          toLink.map((m) => m.id),
        ),
        or(isNull(members.userId), eq(members.userId, userId)),
      ),
    )
    .returning({ id: members.id });
  const ids = new Set(linked.map((row) => row.id));
  const won = toLink.filter((m) => ids.has(m.id));
  if (won.length === 0) return won;
  const teamIds = [...new Set(won.map((m) => m.teamId))];
  await db.batch([
    // Their row on the Team and Members screens just changed.
    db.update(teams).set({ changedAt: now }).where(inArray(teams.id, teamIds)),
    ...won.map((member) =>
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: member.teamId,
        actorId: member.id,
        action: "member.joined",
        target: member.id,
        at: now,
      }),
    ),
  ]);
  return won;
}
