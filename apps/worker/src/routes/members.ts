import {
  addMemberRequestSchema,
  canManageRole,
  editMemberRequestSchema,
  handOverRequestSchema,
  type HandOverResponse,
  type HandoverPlanResponse,
  idSchema,
  isManager,
  type ListMembersResponse,
  type MemberResponse,
  type MemberSummary,
  INVITE_RESEND_GAP_MS,
  type ResendInviteResponse,
  type Role,
  zonedDaySpan,
} from "@tishu/shared";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import type { z } from "zod";
import { ulid } from "ulid";
import { requireCan } from "../auth/permissions";
import { checkSeatFree } from "../lib/plans";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  connectorGrants,
  emailLog,
  members as membersTable,
  projectAccess,
  projects,
  pushSubscriptions,
  sessions,
  tasks,
  teams,
  templates,
} from "../db/schema";
import {
  branchCandidates,
  heldWorkOf,
  loadHeldWork,
  type Moves,
  moveStatements,
  taskCandidates,
  tellReceivers,
} from "../lib/handover";
import { runtimeFor } from "../notify";
import { inviteEmail } from "../email/messages";
import { type Mailer, mailerFor, sendEmail } from "../email/send";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

type MemberRow = typeof membersTable.$inferSelect;
type Actor = AuthContext["member"];

async function listSummaries(db: Db, teamId: string, now: number, onlyId?: string) {
  const inTeam = onlyId
    ? and(eq(membersTable.teamId, teamId), eq(membersTable.id, onlyId))
    : eq(membersTable.teamId, teamId);
  const [rows, access, devices] = await Promise.all([
    db.select().from(membersTable).where(inTeam).orderBy(asc(membersTable.createdAt)),
    db
      .select({ memberId: projectAccess.memberId, id: projects.id, name: projects.name })
      .from(projectAccess)
      .innerJoin(projects, eq(projectAccess.projectId, projects.id))
      .where(and(eq(projectAccess.teamId, teamId), isNull(projects.archivedAt)))
      .orderBy(asc(projects.sort)),
    db
      .select({ memberId: sessions.memberId, n: count() })
      .from(sessions)
      .where(and(eq(sessions.teamId, teamId), gt(sessions.expiresAt, now)))
      .groupBy(sessions.memberId),
  ]);

  return rows.map((m): MemberSummary => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    status: m.status,
    endsOn: m.endsOn,
    linked: m.userId !== null,
    erased: m.erasedAt !== null,
    projects: access.filter((a) => a.memberId === m.id).map((a) => ({ id: a.id, name: a.name })),
    deviceCount: devices.find((d) => d.memberId === m.id)?.n ?? 0,
  }));
}

async function getSummary(db: Db, teamId: string, memberId: string, now: number) {
  const [summary] = await listSummaries(db, teamId, now, memberId);
  if (!summary) throw apiError(404, "not_found");
  return summary;
}

/** The target member, only if they belong to the signed-in manager's team. Anyone else's id is a plain 404. */
async function findTeamMember(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [member] = await db
    .select()
    .from(membersTable)
    .where(and(eq(membersTable.id, id.data), eq(membersTable.teamId, teamId)));
  if (!member) throw apiError(404, "not_found");
  return member;
}

/** Only an owner manages owners and admins, and nobody revokes or resets themselves. */
function checkCanManage(actor: Actor, target: MemberRow) {
  if (target.id === actor.id) throw apiError(409, "not_yourself");
  if (!canManageRole(actor.role, target.role)) throw apiError(403, "forbidden");
}

/** Taking an owner away (by role change or revoke) must leave the team another owner who is invited or active. */
async function checkNotLastOwner(db: Db, teamId: string, target: MemberRow) {
  if (target.role !== "owner") return;
  const [others] = await db
    .select({ n: count() })
    .from(membersTable)
    .where(
      and(
        eq(membersTable.teamId, teamId),
        eq(membersTable.role, "owner"),
        inArray(membersTable.status, ["invited", "active"]),
        ne(membersTable.id, target.id),
      ),
    );
  if (!others?.n) throw apiError(409, "last_owner");
}

/** Project ids that exist in this team and aren't archived. Managers see every project, so they keep none. */
async function checkedProjectIds(db: Db, teamId: string, role: Role, ids: string[]) {
  if (isManager(role)) return [];
  const unique = [...new Set(ids)];
  if (unique.length === 0) return unique;
  const found = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(eq(projects.teamId, teamId), inArray(projects.id, unique), isNull(projects.archivedAt)),
    );
  if (found.length !== unique.length) throw apiError(400, "bad_request");
  return unique;
}

/** A live playbook on this team, or 400: the picker only offers those. */
async function findPlaybook(db: Db, teamId: string, id: string) {
  const [found] = await db
    .select({
      id: templates.id,
      playbookRole: templates.playbookRole,
      projectId: templates.projectId,
    })
    .from(templates)
    .innerJoin(projects, eq(templates.projectId, projects.id))
    .where(
      and(
        eq(templates.id, id),
        eq(templates.teamId, teamId),
        isNull(templates.archivedAt),
        isNotNull(templates.playbookRole),
        isNull(projects.archivedAt),
      ),
    );
  if (!found) throw apiError(400, "bad_request");
  return found;
}

async function checkEmailFree(db: Db, teamId: string, email: string, exceptId?: string) {
  const [taken] = await db
    .select({ id: membersTable.id })
    .from(membersTable)
    .where(
      and(
        eq(membersTable.teamId, teamId),
        eq(membersTable.email, email),
        ...(exceptId ? [ne(membersTable.id, exceptId)] : []),
      ),
    );
  if (taken) throw apiError(409, "email_taken");
}

/** The end of the chosen day in the team's timezone. `undefined` means unchanged; `null` means no end date. */
function endsOnFrom(endsOn: string | null | undefined, timeZone: string, now: number) {
  if (endsOn === undefined || endsOn === null) return endsOn;
  const end = zonedDaySpan(endsOn, timeZone).end;
  if (end < now) throw apiError(400, "bad_request");
  return end;
}

/**
 * Everything that keeps someone signed in or reachable: sessions, devices waiting to pair, push, and (Gate E) any
 * approvals they gave an app like Claude, which would otherwise come back to life when they sign in again.
 */
const signOutEverywhere = (db: Db, memberId: string, now: number) =>
  [
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, memberId)),
    db.delete(sessions).where(eq(sessions.memberId, memberId)),
    db
      .update(connectorGrants)
      .set({ revokedAt: now })
      .where(and(eq(connectorGrants.memberId, memberId), isNull(connectorGrants.revokedAt))),
  ] as const;

const audit = (
  db: Db,
  ids: { teamId: string; actorId: string; target: string },
  action: string,
  at: number,
) => db.insert(auditLog).values({ id: ulid(at), ...ids, action, at });

const touchTeam = (db: Db, teamId: string, now: number) =>
  db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId));

export const members = new Hono<AppEnv>();

members.use("*", requireCan("manage_members"));

members.get("/", async (c) => {
  const { member, team } = c.var.auth;
  const summaries = await listSummaries(getDb(c.env), team.id, Date.now());
  return c.json<ListMembersResponse>({
    youId: member.id,
    yourRole: member.role,
    members: summaries,
    emailOn: mailerFor(c.env) !== null,
  });
});

/** Step 5.02: the invite email to one member. Returns whether it went. */
async function emailInvite(
  db: Db,
  mailer: Mailer,
  team: { id: string; name: string },
  target: { id: string; email: string },
  now: number,
) {
  const status = await sendEmail(
    db,
    mailer.config,
    mailer.sender,
    {
      teamId: team.id,
      memberId: target.id,
      to: target.email,
      kind: "invite",
      message: inviteEmail({
        teamName: team.name,
        appOrigin: mailer.config.appOrigin,
        email: target.email,
      }),
    },
    now,
  );
  return status === "sent";
}

members.get("/options", async (c) => {
  const { team } = c.var.auth;
  const rows = await getDb(c.env)
    .select({ id: projects.id, name: projects.name, parentId: projects.parentId })
    .from(projects)
    .where(and(eq(projects.teamId, team.id), isNull(projects.archivedAt)))
    .orderBy(asc(projects.sort));
  const parents = new Set(rows.map((p) => p.parentId));
  return c.json({
    teamName: team.name,
    // End dates are whole days in the team's time zone; the form shows and sends them that way.
    timeZone: team.timezone,
    // Branches like "KovaanOS" and "Labs" group the rest; access is given on the projects under them.
    projects: rows.filter((p) => !parents.has(p.id)).map(({ id, name }) => ({ id, name })),
  });
});

type BatchItem = Parameters<Db["batch"]>[0][number];
type NewMember = Omit<z.output<typeof addMemberRequestSchema>, "endsOn" | "playbookId"> & {
  endsOn?: string | null;
  playbookId?: string | null;
};

/**
 * Adds someone to the team: the checks and writes behind "Add person", shared with step 5.12's "Accept" on an
 * applicant. `also` rides in the same batch, so the applicant can't be left half accepted.
 */
export async function addMember(
  env: AppEnv["Bindings"],
  db: Db,
  { member: actor, team }: Pick<AuthContext, "member" | "team">,
  body: NewMember,
  now: number,
  also: (memberId: string) => BatchItem[] = () => [],
) {
  if (!canManageRole(actor.role, body.role)) throw apiError(403, "forbidden");
  // Step 5.04: a full plan stops new people; it never touches the ones already there.
  await checkSeatFree(env, db, team, body.role, now);
  const endsOn = endsOnFrom(body.endsOn, team.timezone, now) ?? null;
  const playbook = body.playbookId ? await findPlaybook(db, team.id, body.playbookId) : null;
  // A playbook for another role was written for other work, and would hand them the wrong first week.
  if (playbook && playbook.playbookRole !== body.role) throw apiError(400, "bad_request");
  // They'll need to see the project their first tasks are in.
  const projectIds = await checkedProjectIds(db, team.id, body.role, [
    ...body.projectIds,
    ...(playbook?.projectId ? [playbook.projectId] : []),
  ]);
  await checkEmailFree(db, team.id, body.email);

  const memberId = ulid(now);
  await db.batch([
    db.insert(membersTable).values({
      id: memberId,
      teamId: team.id,
      name: body.name,
      email: body.email,
      role: body.role,
      endsOn,
      playbookId: playbook?.id ?? null,
      createdAt: now,
    }),
    ...projectIds.map((projectId) =>
      db.insert(projectAccess).values({ teamId: team.id, memberId, projectId }),
    ),
    audit(db, { teamId: team.id, actorId: actor.id, target: memberId }, "member.added", now),
    ...(playbook
      ? [
          audit(
            db,
            { teamId: team.id, actorId: actor.id, target: memberId },
            "member.playbook_set",
            now,
          ),
        ]
      : []),
    touchTeam(db, team.id, now),
    ...also(memberId),
  ]);

  // Step 5.02: the invite goes by email when email is set up. It never fails the add: the copyable invite is still there.
  const mailer = mailerFor(env);
  const emailed = mailer
    ? await emailInvite(db, mailer, team, { id: memberId, email: body.email }, now)
    : undefined;
  return { memberId, emailed };
}

members.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, addMemberRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const { memberId, emailed } = await addMember(c.env, db, auth, body, now);
  return c.json<MemberResponse>(
    {
      member: await getSummary(db, auth.team.id, memberId, now),
      ...(emailed !== undefined && { emailed }),
    },
    201,
  );
});

/** Step 5.02: "Resend invite", for someone added who hasn't signed in yet. */
members.post("/:id/invite", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  if (target.id === actor.id) throw apiError(409, "not_yourself");
  if (!canManageRole(actor.role, target.role)) throw apiError(403, "forbidden");
  if (target.status !== "invited" || target.userId !== null) throw apiError(409, "not_invited");
  if (!target.email) throw apiError(409, "no_email");
  const mailer = mailerFor(c.env);
  if (!mailer) throw apiError(409, "email_off");

  const [recent] = await db
    .select({ at: emailLog.createdAt })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.memberId, target.id),
        eq(emailLog.kind, "invite"),
        eq(emailLog.status, "sent"),
        gte(emailLog.createdAt, now - INVITE_RESEND_GAP_MS),
      ),
    )
    .orderBy(desc(emailLog.createdAt))
    .limit(1);
  if (recent) throw apiError(429, "invite_too_soon");

  if (!(await emailInvite(db, mailer, team, { id: target.id, email: target.email }, now))) {
    throw apiError(503, "email_failed");
  }
  await audit(
    db,
    { teamId: team.id, actorId: actor.id, target: target.id },
    "member.invite_sent",
    now,
  );
  return c.json<ResendInviteResponse>({ ok: true });
});

members.patch("/:id", async (c) => {
  const { member: actor, team } = c.var.auth;
  const body = await parseJson(c, editMemberRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));

  const newRole = body.role !== undefined && body.role !== target.role ? body.role : undefined;
  const newEmail = body.email !== undefined && body.email !== target.email ? body.email : undefined;
  const endsOn = endsOnFrom(body.endsOn, team.timezone, now);

  // Name, projects and end date are everyday edits, also of yourself. Role and email decide who gets in as what.
  if (target.id === actor.id) {
    if (newRole !== undefined || newEmail !== undefined) throw apiError(409, "not_yourself");
  } else if (!canManageRole(actor.role, target.role)) {
    throw apiError(403, "forbidden");
  }
  if (newRole !== undefined) {
    if (!canManageRole(actor.role, newRole)) throw apiError(403, "forbidden");
    await checkNotLastOwner(db, team.id, target);
  }
  if (newEmail !== undefined) await checkEmailFree(db, team.id, newEmail, target.id);

  const role = newRole ?? target.role;
  const projectIds =
    body.projectIds !== undefined || newRole !== undefined
      ? await checkedProjectIds(db, team.id, role, body.projectIds ?? [])
      : undefined;
  // An ended person given a later end date, or none, can come back: they sign in again.
  const comesBack = target.status === "ended" && endsOn !== undefined;
  // Step 5.04: coming back, or moving between a guest and a team seat, takes a seat of the new kind.
  const holdsSeat = target.status === "active" || target.status === "invited";
  const seatKindChanges =
    newRole !== undefined && (newRole === "guest") !== (target.role === "guest");
  if (comesBack || (holdsSeat && seatKindChanges)) {
    await checkSeatFree(c.env, db, team, role, now, target.id);
  }

  const ids = { teamId: team.id, actorId: actor.id, target: target.id };
  const changes = {
    ...(body.name !== undefined && { name: body.name }),
    ...(newRole !== undefined && { role: newRole }),
    ...(endsOn !== undefined && { endsOn }),
    // A new address is a new person as far as sign-in goes: unlink the old Google account and start again.
    ...(newEmail !== undefined && { email: newEmail, userId: null }),
    ...(((newEmail !== undefined && target.status === "active") || comesBack) && {
      status: "invited" as const,
    }),
  };
  await db.batch([
    touchTeam(db, team.id, now),
    // An edit that repeats what's stored (the same email in other capitals, say) changes no columns.
    ...(Object.keys(changes).length === 0
      ? []
      : [
          db
            .update(membersTable)
            .set(changes)
            .where(and(eq(membersTable.id, target.id), eq(membersTable.teamId, team.id))),
        ]),
    ...(projectIds === undefined
      ? []
      : [
          db.delete(projectAccess).where(eq(projectAccess.memberId, target.id)),
          ...projectIds.map((projectId) =>
            db.insert(projectAccess).values({ teamId: team.id, memberId: target.id, projectId }),
          ),
        ]),
    ...(newEmail !== undefined ? signOutEverywhere(db, target.id, now) : []),
    ...(newRole !== undefined ? [audit(db, ids, "member.role_changed", now)] : []),
    ...(newEmail !== undefined ? [audit(db, ids, "member.email_changed", now)] : []),
    ...(body.name !== undefined || body.projectIds !== undefined || endsOn !== undefined
      ? [audit(db, ids, "member.edited", now)]
      : []),
  ]);

  return c.json<MemberResponse>({ member: await getSummary(db, team.id, target.id, now) });
});

members.post("/:id/revoke", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  checkCanManage(actor, target);
  if (target.status === "revoked") throw apiError(409, "already_revoked");
  await checkNotLastOwner(db, team.id, target);

  await db.batch([
    db
      .update(membersTable)
      .set({ status: "revoked" as const, statusBeforeRevoke: target.status })
      .where(eq(membersTable.id, target.id)),
    ...signOutEverywhere(db, target.id, now),
    audit(db, { teamId: team.id, actorId: actor.id, target: target.id }, "member.revoked", now),
    touchTeam(db, team.id, now),
  ]);

  return c.json<MemberResponse>({ member: await getSummary(db, team.id, target.id, now) });
});

members.post("/:id/restore", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  checkCanManage(actor, target);
  if (target.status !== "revoked") throw apiError(409, "not_revoked");
  // Step 5.06: their details are gone, so there is nobody to bring back. They can be added again as new.
  if (target.erasedAt !== null) throw apiError(409, "member_erased");

  // Back to where they were (step 1.05). Revoking deleted their sessions, so they sign in again either way; an
  // active member keeps their linked Google account. Past their end date they come back as ended.
  const pastEnd = target.endsOn !== null && target.endsOn <= now;
  const status = pastEnd ? "ended" : (target.statusBeforeRevoke ?? "invited");
  // Step 5.04: back in means a seat again.
  if (status !== "ended") await checkSeatFree(c.env, db, team, target.role, now, target.id);
  await db.batch([
    db
      .update(membersTable)
      .set({ status, statusBeforeRevoke: null })
      .where(eq(membersTable.id, target.id)),
    audit(db, { teamId: team.id, actorId: actor.id, target: target.id }, "member.restored", now),
    touchTeam(db, team.id, now),
  ]);

  return c.json<MemberResponse>({ member: await getSummary(db, team.id, target.id, now) });
});

members.post("/:id/reset-sign-in", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  checkCanManage(actor, target);
  if (target.status === "revoked") throw apiError(409, "already_revoked");

  // For a lost device or the wrong Google account: signs them out everywhere and unlinks the account, so their next
  // sign-in with the invited address links afresh.
  await db.batch([
    db
      .update(membersTable)
      .set({ userId: null, ...(target.status === "active" && { status: "invited" as const }) })
      .where(eq(membersTable.id, target.id)),
    ...signOutEverywhere(db, target.id, now),
    audit(
      db,
      { teamId: team.id, actorId: actor.id, target: target.id },
      "member.sign_in_reset",
      now,
    ),
    touchTeam(db, team.id, now),
  ]);

  return c.json<MemberResponse>({ member: await getSummary(db, team.id, target.id, now) });
});

/**
 * Step 2.12: the handover wizard's view of someone about to be ended or revoked: their open tasks, the hand-ins
 * waiting on their review and the branches they own, with who may take each.
 */
members.get("/:id/handover", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  checkCanManage(actor, target);
  const work = await heldWorkOf(db, team.id, target, true);
  const projectIds = [
    ...new Set([...work.openTasks, ...work.waitingReview].map((task) => task.projectId)),
  ];
  const taskCandidatesByProject = Object.fromEntries(
    await Promise.all(
      projectIds.map(
        async (projectId) =>
          [projectId, await taskCandidates(db, team.id, projectId, target.id)] as const,
      ),
    ),
  );
  return c.json<HandoverPlanResponse>({
    ...work,
    taskCandidates: taskCandidatesByProject,
    branchCandidates: await branchCandidates(db, team.id, target.id),
  });
});

/**
 * Moves the work the owner or admin chose, then ends or revokes the person. Only what was chosen moves; anything left
 * goes to the branch owner after the end date (the cron's fallback). Every pick is checked against what they hold now
 * and who may take it, so a stale wizard is refused rather than half applied.
 */
members.post("/:id/handover", async (c) => {
  const { member: actor, team } = c.var.auth;
  const body = await parseJson(c, handOverRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));
  checkCanManage(actor, target);
  if (body.action === "revoke" && target.status === "revoked") {
    throw apiError(409, "already_revoked");
  }
  if (body.action === "end" && !["invited", "active"].includes(target.status)) {
    throw apiError(409, "already_ended");
  }
  await checkNotLastOwner(db, team.id, target);

  const held = await loadHeldWork(db, team.id, target.id);
  const openById = new Map(held.openTasks.map((task) => [task.id, task]));
  const reviewById = new Map(held.waitingReview.map((task) => [task.id, task]));
  const branchById = new Map(held.branches.map((branch) => [branch.id, branch]));
  const candidates = new Map<string, Set<string>>();
  const mayTake = async (projectId: string, toId: string) => {
    if (!candidates.has(projectId)) {
      const people = await taskCandidates(db, team.id, projectId, target.id);
      candidates.set(projectId, new Set(people.map((p) => p.id)));
    }
    return candidates.get(projectId)?.has(toId) === true;
  };
  const leads = new Set((await branchCandidates(db, team.id, target.id)).map((p) => p.id));

  for (const move of body.tasks) {
    const task = openById.get(move.taskId);
    if (!task || !(await mayTake(task.projectId, move.toId))) throw apiError(400, "bad_handover");
  }
  for (const move of body.reviews) {
    const task = reviewById.get(move.taskId);
    if (!task || !(await mayTake(task.projectId, move.toId))) throw apiError(400, "bad_handover");
  }
  for (const move of body.branches) {
    if (!branchById.has(move.projectId) || !leads.has(move.toId)) {
      throw apiError(400, "bad_handover");
    }
  }

  const taskRows =
    body.tasks.length === 0
      ? []
      : await db
          .select({
            id: tasks.id,
            title: tasks.title,
            projectId: tasks.projectId,
            status: tasks.status,
            dueAt: tasks.dueAt,
            remindBefore: tasks.remindBefore,
            remindAtDeadline: tasks.remindAtDeadline,
          })
          .from(tasks)
          .where(
            and(
              eq(tasks.teamId, team.id),
              inArray(
                tasks.id,
                body.tasks.map((move) => move.taskId),
              ),
            ),
          );
  const rowById = new Map(taskRows.map((row) => [row.id, row]));
  const moves: Moves = {
    tasks: body.tasks.flatMap((move) => {
      const task = rowById.get(move.taskId);
      return task ? [{ task, toId: move.toId }] : [];
    }),
    reviews: body.reviews.map((move) => ({
      task: reviewById.get(move.taskId) ?? { id: move.taskId, title: "" },
      toId: move.toId,
    })),
    branches: body.branches.map((move) => ({
      branch: branchById.get(move.projectId) ?? { id: move.projectId, name: "" },
      toId: move.toId,
    })),
  };

  const ids = { teamId: team.id, actorId: actor.id, target: target.id };
  const leave =
    body.action === "revoke"
      ? [
          db
            .update(membersTable)
            .set({
              status: "revoked" as const,
              // Checked above: someone already revoked is refused.
              statusBeforeRevoke: target.status as Exclude<typeof target.status, "revoked">,
            })
            .where(eq(membersTable.id, target.id)),
          audit(db, ids, "member.revoked", now),
        ]
      : [
          db
            .update(membersTable)
            .set({
              status: "ended" as const,
              endsOn: target.endsOn !== null && target.endsOn <= now ? target.endsOn : now,
            })
            .where(eq(membersTable.id, target.id)),
          audit(db, ids, "member.ended", now),
        ];
  await db.batch([
    ...moveStatements(
      db,
      { teamId: team.id, fromId: target.id, actorId: actor.id, reason: body.action },
      moves,
      now,
    ),
    ...leave,
    ...signOutEverywhere(db, target.id, now),
  ]);
  await tellReceivers(
    runtimeFor(c),
    { teamId: team.id, actorId: actor.id, fromName: target.name, after: false },
    moves,
    now,
  );

  const total = held.openTasks.length + held.waitingReview.length + held.branches.length;
  const moved = moves.tasks.length + moves.reviews.length + moves.branches.length;
  return c.json<HandOverResponse>({
    member: await getSummary(db, team.id, target.id, now),
    moved,
    left: total - moved,
  });
});
