import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { auditLog, members, sessions, signInMethods, teams, users } from "../db/schema";
import { log } from "../lib/log";
import { describeError } from "../lib/http";
import { notifyAdmins, type Runtime } from "../notify";
import { startPlaybook } from "../templates";
import { SIGN_IN_PROVIDERS, type SignInProvider } from "@tishu/shared";
import { newSession } from "./sessions";
import { teamAllows } from "./sign-in-policy";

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
  | { kind: "not_invited"; email: string; userId: string; methodId: string }
  /** Step 5.03: they're on a team, but none of their teams lets them in this way. */
  | { kind: "method_not_allowed"; allowed: SignInProvider[] };

/** Someone a sign-in provider has vouched for: who they are there, and an address that way has proved is theirs. */
export type VerifiedIdentity = {
  provider: SignInProvider;
  /** The provider's own id for them: Google's `sub`, Microsoft's `tid:oid`, or the address for an email code. */
  subject: string;
  /** Lower case, and verified by the provider. Never an address someone only typed. */
  email: string;
  name: string;
  avatarUrl: string | null;
};

const isLive = (member: Member, now: number) =>
  member.status === "active" && (member.endsOn === null || member.endsOn > now);

const allows = teamAllows;

/**
 * Verified identity → user → session, in one place, for every way in (steps 1.06 and 5.03) and the phone app later.
 *
 * - The user is found by the provider's own id, never by email: an address can change hands, an id can't.
 * - A new way in joins an existing account only when that account already has a way in that proved the same verified
 *   address, and only one account has. Otherwise it is an account of its own.
 * - Every invitation for the verified address that no other account holds is linked to this user and made active, in
 *   teams that allow this way in. A membership already linked to a different account is left alone; an admin uses
 *   Reset sign-in to move it.
 * - With no active membership in a team that allows this way in, nobody gets a session. Revoked and ended memberships
 *   don't count.
 * - The session opens the team they used last, if they're still active there and it allows this way in, otherwise
 *   their oldest such membership.
 */
export async function signInWithIdentity(
  runtime: Runtime,
  identity: VerifiedIdentity,
  now: number,
  deviceName: string | null = null,
): Promise<SignInResult> {
  const { db } = runtime;
  const { userId, methodId } = await findOrCreateUser(db, identity, now);

  const invitations = await db
    .select({ member: members, team: teams })
    .from(members)
    .innerJoin(teams, eq(members.teamId, teams.id))
    .where(
      and(
        eq(members.email, identity.email),
        inArray(members.status, ["invited", "active"]),
        or(isNull(members.userId), eq(members.userId, userId)),
        or(isNull(members.endsOn), gt(members.endsOn, now)),
      ),
    );
  const toLink = invitations
    .filter((row) => allows(row.team, identity.provider))
    .map((row) => row.member)
    .filter((m) => m.userId === null || m.status === "invited");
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
    .where(
      and(
        eq(members.userId, userId),
        eq(members.status, "active"),
        // Step 5.06: a team past its 30 days after a deletion request is being removed; nobody opens it.
        or(isNull(teams.deletionDueAt), gt(teams.deletionDueAt, now)),
      ),
    )
    .orderBy(asc(members.createdAt), asc(members.id));
  const liveAnyWay = rows.filter((row) => isLive(row.member, now));
  const live = liveAnyWay.filter((row) => allows(row.team, identity.provider));
  if (live.length === 0) {
    // On a team, or invited to one, that wants another way in: say which, rather than "not invited".
    const elsewhere = [
      ...liveAnyWay.map((row) => row.team),
      ...invitations.filter((row) => !allows(row.team, identity.provider)).map((row) => row.team),
    ];
    if (elsewhere.length > 0) {
      const allowed = SIGN_IN_PROVIDERS.filter((p) => elsewhere.some((team) => allows(team, p)));
      return { kind: "method_not_allowed", allowed };
    }
    return { kind: "not_invited", email: identity.email, userId, methodId };
  }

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
  if (!chosen) return { kind: "not_invited", email: identity.email, userId, methodId };

  const session = await newSession(
    { userId, teamId: chosen.team.id, memberId: chosen.member.id, signInMethodId: methodId },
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

/** The account and the way in that this identity belongs to, made on first use. */
async function findOrCreateUser(db: Db, identity: VerifiedIdentity, now: number) {
  const byWay = and(
    eq(signInMethods.provider, identity.provider),
    eq(signInMethods.subject, identity.subject),
  );
  const [existing] = await db
    .select({ methodId: signInMethods.id, methodEmail: signInMethods.email, user: users })
    .from(signInMethods)
    .innerJoin(users, eq(users.id, signInMethods.userId))
    .where(byWay);
  if (existing) {
    const { user } = existing;
    // An email code proves only the address: it never changes the name or picture another way set.
    const profile =
      identity.provider === "email"
        ? { email: identity.email }
        : { email: identity.email, name: identity.name, avatarUrl: identity.avatarUrl };
    await db.batch([
      db
        .update(signInMethods)
        .set({ email: identity.email, lastUsedAt: now })
        .where(eq(signInMethods.id, existing.methodId)),
      db.update(users).set(profile).where(eq(users.id, user.id)),
    ]);
    return { userId: user.id, methodId: existing.methodId };
  }

  // A new way in. It joins the one account that has already proved this address another way. With none, or with two
  // (the address changed hands), or when that account already has a way in with this same provider (a second Google
  // account for the address: the address changed hands there), it starts an account of its own.
  const owners = await db
    .select({ userId: signInMethods.userId, provider: signInMethods.provider })
    .from(signInMethods)
    .where(eq(signInMethods.email, identity.email))
    .limit(10);
  const ownerIds = new Set(owners.map((row) => row.userId));
  const sameProvider = owners.some((row) => row.provider === identity.provider);
  const joinUserId = ownerIds.size === 1 && !sameProvider ? [...ownerIds][0] : undefined;
  const methodId = ulid(now);
  const userId = joinUserId ?? ulid(now);
  // Two first sign-ins at once would both reach here; the unique index on (provider, subject) keeps one way in, and
  // the other reads it. The losing account, if one was made, has no way in and is never used.
  const addMethod = db
    .insert(signInMethods)
    .values({
      id: methodId,
      userId,
      provider: identity.provider,
      subject: identity.subject,
      email: identity.email,
      createdAt: now,
      lastUsedAt: now,
    })
    .onConflictDoNothing();
  if (joinUserId) {
    await addMethod;
  } else {
    await db.batch([
      db.insert(users).values({
        id: userId,
        email: identity.email,
        name: identity.name,
        avatarUrl: identity.avatarUrl,
        createdAt: now,
      }),
      addMethod,
    ]);
  }
  const [row] = await db
    .select({ userId: signInMethods.userId, methodId: signInMethods.id })
    .from(signInMethods)
    .where(byWay);
  if (!row) throw new Error("Sign-in method missing after insert");
  if (row.methodId === methodId) log.info("Sign-in method added", { provider: identity.provider });
  return row;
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
