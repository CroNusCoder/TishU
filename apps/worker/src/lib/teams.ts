import { sessionProvider, teamAllows } from "../auth/sign-in-policy";
import {
  type CreateTeamRequest,
  MAX_TEAMS_CREATED_PER_USER,
  type SetupBlock,
  SETUP_ITEMS,
  type SetupItem,
  teamCreationMode,
  TEAMS_PER_IP_PER_DAY,
  TEAMS_PER_USER_PER_DAY,
} from "@tishu/shared";
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { ulid } from "ulid";
import { newSession, sessionExpiry } from "../auth/sessions";
import { giveBackAttempts, takeAttempt, type ThrottleRule } from "../auth/throttle";
import type { Db } from "../db/client";
import {
  auditLog,
  checklistItems,
  guides,
  guideVersions,
  members,
  projects,
  sessions,
  taskGuides,
  tasks,
  teams,
  users,
  waitlist,
} from "../db/schema";
import { addToSearch, guideSearchText, taskSearchText } from "../search";
import { apiError } from "./http";
import { nextTaskNumber } from "./task-numbers";

const DAY_MS = 24 * 60 * 60 * 1000;

export const userCreateRule = (userId: string): ThrottleRule => ({
  key: `team-create:user:${userId}`,
  limit: TEAMS_PER_USER_PER_DAY,
  windowMs: DAY_MS,
});

export const ipCreateRule = (ip: string): ThrottleRule => ({
  key: `team-create:ip:${ip}`,
  limit: TEAMS_PER_IP_PER_DAY,
  windowMs: DAY_MS,
});

/**
 * Whether this account may create a team, and if not, why. Waitlist mode looks the address up as Google verified it;
 * the waitlist stores addresses trimmed and lowercased, like members.
 */
export async function creationBlock(
  db: Db,
  env: { TEAM_CREATION?: string },
  user: { id: string; email: string },
): Promise<SetupBlock | null> {
  const [owned] = await db.select({ n: count() }).from(teams).where(eq(teams.createdBy, user.id));
  if ((owned?.n ?? 0) >= MAX_TEAMS_CREATED_PER_USER) return "too_many_teams";
  if (teamCreationMode(env.TEAM_CREATION) === "open") return null;
  const [entry] = await db
    .select({ approvedAt: waitlist.approvedAt })
    .from(waitlist)
    .where(eq(waitlist.email, user.email.trim().toLowerCase()));
  if (!entry) return "not_on_waitlist";
  return entry.approvedAt === null ? "waitlist_pending" : null;
}

/** The signed-in person's live memberships, oldest first: the teams they can switch between. */
export async function liveTeamsOf(db: Db, userId: string, now: number) {
  const rows = await db
    .select({ member: members, team: teams })
    .from(members)
    .innerJoin(teams, eq(members.teamId, teams.id))
    .where(
      and(
        eq(members.userId, userId),
        eq(members.status, "active"),
        or(isNull(members.endsOn), gt(members.endsOn, now)),
        // Step 5.06: a team whose 30 days after a deletion request are over is being removed.
        or(isNull(teams.deletionDueAt), gt(teams.deletionDueAt, now)),
      ),
    )
    .orderBy(asc(members.createdAt), asc(members.id));
  return rows;
}

const SAMPLE_GUIDE = `This is a sample guide. Guides are how your team writes down the way things are done, once, so
nobody has to ask twice.

## What goes in a guide
- The steps, in order, with the reason for anything surprising.
- What "done" looks like, with an example.
- Who to ask when the guide doesn't cover it.

## Linking guides to work
When you assign a task, link the guides it needs. The person doing it sees them right on the task.

Edit this guide or archive it once your team has its own.`;

const SAMPLE_TASK_DETAILS = `A short tour of TishU. Tick each item as you go, then mark the task done.

Your team starts with this task, a sample project and a sample guide. Rename or archive them whenever you like.`;

const SAMPLE_STEPS = [
  "Open the map and add a project for something your team is working on",
  "Invite one person from Members, using the Google address they sign in with",
  "Open the sample guide and write one of your own",
  "Assign a task to the person you invited, with a guide linked",
  "Hand this task in for review, then approve it yourself",
];

/**
 * Creates a team with the signed-in account as its owner, the small sample from step 5.01, and a session in it. The
 * caller checks the gate first; this checks the per-person and per-address limits, which count every creation.
 */
export async function createTeam(
  db: Db,
  input: {
    user: { id: string; name: string; email: string };
    team: Required<CreateTeamRequest>;
    ip: string;
    /** For someone with no session yet (the setup grant): the device a new session is for. Null opens none. */
    newSessionFor: { deviceName: string | null; signInMethodId: string | null } | null;
  },
  now: number,
) {
  const { user, team: wanted } = input;
  const [slugTaken] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(eq(teams.slug, wanted.slug));
  if (slugTaken) throw apiError(409, "slug_taken");

  const rules = [userCreateRule(user.id), ipCreateRule(input.ip)];
  const allowed = await Promise.all(rules.map((rule) => takeAttempt(db, rule, now)));
  if (allowed.some((ok) => !ok)) throw apiError(429, "rate_limited");

  const teamId = ulid(now);
  const ownerId = ulid(now);
  const projectId = ulid(now);
  const guideId = ulid(now);
  const taskId = ulid(now);
  const numbering = nextTaskNumber(db, teamId);
  const session = input.newSessionFor
    ? await newSession(
        {
          userId: user.id,
          teamId,
          memberId: ownerId,
          signInMethodId: input.newSessionFor.signInMethodId,
        },
        null,
        now,
        input.newSessionFor.deviceName,
      )
    : null;
  try {
    await db.batch([
      db.insert(teams).values({
        id: teamId,
        name: wanted.name,
        slug: wanted.slug,
        taskPrefix: wanted.taskPrefix,
        timezone: wanted.timezone,
        createdBy: user.id,
        setup: { projectId, guideId, taskId, dismissedAt: null },
        changedAt: now,
        createdAt: now,
      }),
      db.insert(members).values({
        id: ownerId,
        teamId,
        userId: user.id,
        name: user.name,
        email: user.email.trim().toLowerCase(),
        role: "owner",
        status: "active",
        createdAt: now,
      }),
      db.insert(projects).values({
        id: projectId,
        teamId,
        name: "Getting started",
        status: "building",
        ownerMemberId: ownerId,
        createdAt: now,
      }),
      db.insert(guides).values({
        id: guideId,
        teamId,
        projectId,
        title: "How we write guides",
        bodyMd: SAMPLE_GUIDE,
        version: 1,
        updatedBy: ownerId,
        updatedAt: now,
        createdAt: now,
      }),
      db.insert(guideVersions).values({
        teamId,
        guideId,
        version: 1,
        bodyMd: SAMPLE_GUIDE,
        updatedBy: ownerId,
        at: now,
      }),
      addToSearch(db, {
        kind: "guide",
        refId: guideId,
        teamId,
        projectId,
        text: guideSearchText({ title: "How we write guides", body: SAMPLE_GUIDE }),
      }),
      numbering.bump,
      db.insert(tasks).values({
        id: taskId,
        teamId,
        number: numbering.number,
        projectId,
        title: "Your first ten minutes in TishU",
        details: SAMPLE_TASK_DETAILS,
        assigneeId: ownerId,
        createdBy: ownerId,
        // A tour, not a deadline: no reminders.
        remindBefore: false,
        remindAtDeadline: false,
        createdAt: now,
        updatedAt: now,
      }),
      addToSearch(db, {
        kind: "task",
        refId: taskId,
        teamId,
        projectId,
        text: taskSearchText({
          title: "Your first ten minutes in TishU",
          details: SAMPLE_TASK_DETAILS,
        }),
      }),
      ...SAMPLE_STEPS.map((label, sort) =>
        db.insert(checklistItems).values({ id: ulid(now), teamId, taskId, label, sort }),
      ),
      db.insert(taskGuides).values({ teamId, taskId, guideId }),
      db.insert(auditLog).values({
        id: ulid(now),
        teamId,
        actorId: ownerId,
        action: "team.created",
        target: teamId,
        at: now,
      }),
      ...(session ? [db.insert(sessions).values(session.row)] : []),
      db.update(users).set({ currentTeamId: teamId }).where(eq(users.id, user.id)),
    ]);
  } catch (error) {
    // Two people taking the same slug at once: the unique index keeps one. The other's attempt isn't counted.
    await giveBackAttempts(db, rules, now);
    const [taken] = await db
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.slug, wanted.slug));
    if (taken) throw apiError(409, "slug_taken");
    throw error;
  }
  return { teamId, session };
}

/**
 * Moves a session to another of the account's teams. Only a live membership of the same account counts, so a
 * session never reaches a team its person isn't in. The device's push subscription stays with the team it was made in
 * and is dropped: notifications follow the team the device shows.
 */
export async function switchSession(
  db: Db,
  session: { id: string; userId: string; signInMethodId: string | null },
  teamId: string,
  now: number,
) {
  const [row] = (await liveTeamsOf(db, session.userId, now)).filter((r) => r.team.id === teamId);
  if (!row) throw apiError(404, "not_found");
  // Step 5.03: a team that doesn't allow the way this session signed in can't be opened with it.
  if (!teamAllows(row.team, await sessionProvider(db, session.signInMethodId))) {
    throw apiError(409, "sign_in_method_not_allowed");
  }
  const expiresAt = sessionExpiry(now, row.member.endsOn);
  await db.batch([
    db
      .update(sessions)
      .set({ teamId, memberId: row.member.id, lastSeenAt: now, expiresAt })
      .where(and(eq(sessions.id, session.id), eq(sessions.userId, session.userId))),
    db.update(users).set({ currentTeamId: teamId }).where(eq(users.id, session.userId)),
  ]);
  return { team: row.team, member: row.member, expiresAt };
}

/** Owners other than this one who are still invited or active. A team always keeps at least one. */
export async function otherOwners(db: Db, teamId: string, memberId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        eq(members.role, "owner"),
        inArray(members.status, ["invited", "active"]),
        ne(members.id, memberId),
      ),
    );
  return row?.n ?? 0;
}

/**
 * The setup checklist, worked out from the team itself so it can never drift: each item is done once the team has
 * done it outside the sample. Null for teams made before step 5.01, and once dismissed.
 */
export async function setupChecklist(db: Db, teamId: string) {
  const [team] = await db.select({ setup: teams.setup }).from(teams).where(eq(teams.id, teamId));
  const setup = team?.setup;
  if (!setup || setup.dismissedAt !== null) return null;
  const [[invited], [ownProject], [ownGuide], [assigned]] = await Promise.all([
    db
      .select({ n: count() })
      .from(members)
      .where(
        and(
          eq(members.teamId, teamId),
          ne(members.role, "owner"),
          inArray(members.status, ["invited", "active"]),
        ),
      ),
    db
      .select({ n: count() })
      .from(projects)
      .where(and(eq(projects.teamId, teamId), ne(projects.id, setup.projectId))),
    db
      .select({ n: count() })
      .from(guides)
      .where(and(eq(guides.teamId, teamId), ne(guides.id, setup.guideId))),
    db
      .select({ n: count() })
      .from(tasks)
      .where(
        and(eq(tasks.teamId, teamId), ne(tasks.id, setup.taskId), isNotNull(tasks.assigneeId)),
      ),
  ]);
  const done: Record<SetupItem, boolean> = {
    invite: (invited?.n ?? 0) > 0,
    tree: (ownProject?.n ?? 0) > 0,
    guide: (ownGuide?.n ?? 0) > 0,
    assign: (assigned?.n ?? 0) > 0,
  };
  return { items: SETUP_ITEMS.map((key) => ({ key, done: done[key] })) };
}
