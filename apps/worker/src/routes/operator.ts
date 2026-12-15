import {
  idSchema,
  operatorAuditQuerySchema,
  operatorGalleryActionSchema,
  operatorGalleryQuerySchema,
  type OperatorGalleryItem,
  type OperatorAuditResponse,
  operatorGrantPlanRequestSchema,
  type OperatorMe,
  operatorSuspendRequestSchema,
  type OperatorTeamResponse,
  operatorTeamsQuerySchema,
  type OperatorTeamsResponse,
  OPERATOR_ACTIONS,
  OPERATOR_PAGE_SIZE,
  operatorWaitlistQuerySchema,
  type OperatorWaitlistResponse,
  setStatusNoteBodySchema,
  type StatusResponse,
  TEAM_SIZES,
} from "@tishu/shared";
import { and, desc, eq, isNotNull, isNull, lt } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import { grantedPlanUntil } from "../db/plan-grant";
import {
  auditLog,
  galleryTemplates,
  operatorAudit,
  statusNote,
  teams,
  waitlist,
} from "../db/schema";
import { waitlistApprovedEmail } from "../email/messages";
import { mailerFor, sendEmail } from "../email/send";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { log } from "../lib/log";
import { liveRooms } from "../live/announce";
import { maskEmail } from "../operator/config";
import { operatorAuditRow } from "../operator/audit";
import { requestCountsOn } from "../operator/requests";
import { endOperatorSession, type OperatorAppEnv, requireOperator } from "../operator/session";
import { operatorTeam, operatorTeamPage } from "../operator/teams";
import { STATUS_NOTE_ID } from "./status";

/**
 * Step 5.07: the operator console's API. `requireOperator` (operator/session.ts) runs first, so everything here has an
 * operator session; anyone else got a 404 before reaching it. Every change writes an `operator_audit` row in the same
 * batch as the change itself, and an action on a team also writes a line in that team's own audit log.
 */
export const operator = new Hono<OperatorAppEnv>();
operator.use("*", requireOperator);

const ACTIONS = new Set<string>(OPERATOR_ACTIONS);

operator.get("/me", (c) => {
  const { email, expiresAt } = c.var.operator;
  return c.json<OperatorMe>({ email, expiresAt, requestCounts: requestCountsOn(c.env) });
});

operator.post("/signout", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const { id, email } = c.var.operator;
  await db
    .insert(operatorAudit)
    .values(operatorAuditRow({ operatorEmail: email, action: "operator.signed_out" }, now));
  await endOperatorSession(c, db, id);
  return c.json({ ok: true });
});

operator.get("/teams", async (c) => {
  const query = parseQuery(c, operatorTeamsQuerySchema);
  const page = await operatorTeamPage(c.env, getDb(c.env), query, Date.now());
  return c.json<OperatorTeamsResponse>(page);
});

operator.get("/teams/:id", async (c) => {
  const team = await operatorTeam(c.env, getDb(c.env), c.req.param("id"), Date.now());
  if (!team) throw apiError(404, "not_found");
  return c.json<OperatorTeamResponse>({ team });
});

/** A team the operator may act on: it exists and isn't already being removed. */
async function actionableTeam(db: ReturnType<typeof getDb>, teamId: string, now: number) {
  const [team] = await db
    .select({
      id: teams.id,
      timezone: teams.timezone,
      plan: teams.plan,
      planUntil: teams.planUntil,
      billingStatus: teams.billingStatus,
      suspendedAt: teams.suspendedAt,
      deletionDueAt: teams.deletionDueAt,
    })
    .from(teams)
    .where(eq(teams.id, teamId));
  if (!team) throw apiError(404, "not_found");
  if (team.deletionDueAt !== null && team.deletionDueAt <= now) throw apiError(404, "not_found");
  return team;
}

/** A team's own audit line for an operator's action. The operator isn't one of its members, so no actor. */
const teamAuditRow = (
  teamId: string,
  action: string,
  detail: Record<string, unknown>,
  now: number,
) => ({
  id: ulid(now),
  teamId,
  actorId: null,
  source: "api" as const,
  action,
  target: teamId,
  targetKind: "team",
  targetId: teamId,
  detail: { ...detail, by: "operator" },
  at: now,
});

operator.post("/teams/:id/plan", async (c) => {
  const body = await parseJson(c, operatorGrantPlanRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const team = await actionableTeam(db, c.req.param("id"), now);
  // A paying team's plan follows its subscription: a grant here would be undone by the next payment event.
  if (team.billingStatus !== null && team.billingStatus !== "canceled") {
    throw apiError(409, "operator_billing_active");
  }
  const until = grantedPlanUntil(team, body.plan, body.until, now);
  if (until === "past") throw apiError(400, "operator_until_past");
  const detail = {
    from: team.plan,
    fromUntil: team.planUntil,
    plan: body.plan,
    until,
  };
  await db.batch([
    db
      .update(teams)
      .set({ plan: body.plan, planUntil: until, changedAt: now })
      .where(eq(teams.id, team.id)),
    db
      .insert(auditLog)
      .values(teamAuditRow(team.id, "team.plan_granted", { plan: body.plan, until }, now)),
    db.insert(operatorAudit).values(
      operatorAuditRow(
        {
          operatorEmail: c.var.operator.email,
          action: "team.plan_granted",
          teamId: team.id,
          target: team.id,
          detail: { ...detail, reason: body.reason },
        },
        now,
      ),
    ),
  ]);
  log.info("Operator granted a plan", {
    operator: maskEmail(c.var.operator.email),
    plan: body.plan,
  });
  const summary = await operatorTeam(c.env, db, team.id, now);
  if (!summary) throw apiError(404, "not_found");
  return c.json<OperatorTeamResponse>({ team: summary });
});

operator.post("/teams/:id/suspend", async (c) => {
  const body = await parseJson(c, operatorSuspendRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const team = await actionableTeam(db, c.req.param("id"), now);
  if (team.suspendedAt !== null) throw apiError(409, "operator_already_suspended");
  await db.batch([
    db
      .update(teams)
      .set({ suspendedAt: now, changedAt: now })
      .where(and(eq(teams.id, team.id), isNull(teams.suspendedAt))),
    db.insert(auditLog).values(teamAuditRow(team.id, "team.suspended", {}, now)),
    db.insert(operatorAudit).values(
      operatorAuditRow(
        {
          operatorEmail: c.var.operator.email,
          action: "team.suspended",
          teamId: team.id,
          target: team.id,
          detail: { reason: body.reason },
        },
        now,
      ),
    ),
  ]);
  await tellTeam(c.env, team.id);
  log.info("Operator suspended a team", { operator: maskEmail(c.var.operator.email) });
  const summary = await operatorTeam(c.env, db, team.id, now);
  if (!summary) throw apiError(404, "not_found");
  return c.json<OperatorTeamResponse>({ team: summary });
});

operator.post("/teams/:id/unsuspend", async (c) => {
  const body = await parseJson(c, operatorSuspendRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const team = await actionableTeam(db, c.req.param("id"), now);
  if (team.suspendedAt === null) throw apiError(409, "operator_not_suspended");
  await db.batch([
    db
      .update(teams)
      .set({ suspendedAt: null, changedAt: now })
      .where(and(eq(teams.id, team.id), isNotNull(teams.suspendedAt))),
    db
      .insert(auditLog)
      .values(
        teamAuditRow(team.id, "team.unsuspended", { suspendedFor: now - team.suspendedAt }, now),
      ),
    db.insert(operatorAudit).values(
      operatorAuditRow(
        {
          operatorEmail: c.var.operator.email,
          action: "team.unsuspended",
          teamId: team.id,
          target: team.id,
          detail: { reason: body.reason, suspendedAt: team.suspendedAt },
        },
        now,
      ),
    ),
  ]);
  await tellTeam(c.env, team.id);
  log.info("Operator restored a team", { operator: maskEmail(c.var.operator.email) });
  const summary = await operatorTeam(c.env, db, team.id, now);
  if (!summary) throw apiError(404, "not_found");
  return c.json<OperatorTeamResponse>({ team: summary });
});

/** Open tabs in the team look again at once, so the banner comes and goes without a reload. */
async function tellTeam(env: Env, teamId: string) {
  try {
    await liveRooms(env)?.announce(teamId, { kind: "team", id: teamId });
  } catch {
    // The app checks every 30 seconds anyway.
  }
}

operator.get("/waitlist", async (c) => {
  const query = parseQuery(c, operatorWaitlistQuerySchema);
  const db = getDb(c.env);
  const rows = await db
    .select({
      id: waitlist.id,
      email: waitlist.email,
      teamSize: waitlist.teamSize,
      note: waitlist.note,
      createdAt: waitlist.createdAt,
      approvedAt: waitlist.approvedAt,
    })
    .from(waitlist)
    .where(
      and(
        query.status === "waiting" ? isNull(waitlist.approvedAt) : isNotNull(waitlist.approvedAt),
        query.cursor ? lt(waitlist.id, query.cursor) : undefined,
      ),
    )
    .orderBy(desc(waitlist.id))
    .limit(OPERATOR_PAGE_SIZE + 1);
  const page = rows.slice(0, OPERATOR_PAGE_SIZE);
  return c.json<OperatorWaitlistResponse>({
    entries: page.map((row) => ({
      ...row,
      teamSize: (TEAM_SIZES as readonly string[]).includes(row.teamSize) ? row.teamSize : "1",
    })),
    nextCursor: rows.length > OPERATOR_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
  });
});

operator.post("/waitlist/:id/approve", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const [entry] = await db
    .select({ id: waitlist.id, email: waitlist.email, approvedAt: waitlist.approvedAt })
    .from(waitlist)
    .where(eq(waitlist.id, c.req.param("id")));
  if (!entry) throw apiError(404, "not_found");
  if (entry.approvedAt !== null) throw apiError(409, "operator_already_approved");
  await db.batch([
    db
      .update(waitlist)
      .set({ approvedAt: now })
      .where(and(eq(waitlist.id, entry.id), isNull(waitlist.approvedAt))),
    db.insert(operatorAudit).values(
      operatorAuditRow(
        {
          operatorEmail: c.var.operator.email,
          action: "waitlist.approved",
          target: entry.id,
        },
        now,
      ),
    ),
  ]);
  // Tell them, where email is set up. A failed send never undoes the approval: they can sign in either way.
  const mailer = mailerFor(c.env);
  const emailed = mailer
    ? (await sendEmail(
        db,
        mailer.config,
        mailer.sender,
        {
          teamId: null,
          memberId: null,
          to: entry.email,
          kind: "waitlist_approved",
          message: waitlistApprovedEmail({
            appOrigin: mailer.config.appOrigin,
            email: entry.email,
          }),
        },
        now,
      )) === "sent"
    : false;
  return c.json({ ok: true, emailed });
});

/**
 * Step 5.08: the status note everyone sees as a banner ("we know about X"). Setting it replaces the one there; the
 * note itself is the operator's own words, so the audit line keeps them.
 */
operator.post("/status", async (c) => {
  const body = await parseJson(c, setStatusNoteBodySchema);
  const db = getDb(c.env);
  const now = Date.now();
  const note = { message: body.message, level: body.level, updatedAt: now };
  await db.batch([
    db
      .insert(statusNote)
      .values({ id: STATUS_NOTE_ID, ...note })
      .onConflictDoUpdate({ target: statusNote.id, set: note }),
    db.insert(operatorAudit).values(
      operatorAuditRow(
        {
          operatorEmail: c.var.operator.email,
          action: "status.note_set",
          detail: { message: body.message, level: body.level },
        },
        now,
      ),
    ),
  ]);
  return c.json<StatusResponse>({ note });
});

operator.post("/status/clear", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const [current] = await db
    .select({ id: statusNote.id })
    .from(statusNote)
    .where(eq(statusNote.id, STATUS_NOTE_ID));
  if (!current) throw apiError(409, "operator_no_status_note");
  await db.batch([
    db.delete(statusNote).where(eq(statusNote.id, STATUS_NOTE_ID)),
    db
      .insert(operatorAudit)
      .values(
        operatorAuditRow(
          { operatorEmail: c.var.operator.email, action: "status.note_cleared" },
          now,
        ),
      ),
  ]);
  return c.json<StatusResponse>({ note: null });
});

operator.get("/audit", async (c) => {
  const query = parseQuery(c, operatorAuditQuerySchema);
  const rows = await getDb(c.env)
    .select()
    .from(operatorAudit)
    .where(query.cursor ? lt(operatorAudit.id, query.cursor) : undefined)
    .orderBy(desc(operatorAudit.id))
    .limit(OPERATOR_PAGE_SIZE + 1);
  const page = rows.slice(0, OPERATOR_PAGE_SIZE);
  return c.json<OperatorAuditResponse>({
    entries: page.flatMap((row) =>
      ACTIONS.has(row.action)
        ? [
            {
              id: row.id,
              operatorEmail: row.operatorEmail,
              action: row.action as OperatorAuditResponse["entries"][number]["action"],
              teamId: row.subjectTeamId,
              target: row.target,
              detail: row.detail,
              at: row.at,
            },
          ]
        : [],
    ),
    nextCursor: rows.length > OPERATOR_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
  });
});

/**
 * Step 5.11: the gallery queue. The operator sees the public copy only: it was scrubbed when the team sent it, and it is
 * what the world will read once approved. Nothing here reads the team's own templates or guides.
 */
operator.get("/gallery", async (c) => {
  const query = parseQuery(c, operatorGalleryQuerySchema);
  const rows = await getDb(c.env)
    .select()
    .from(galleryTemplates)
    .where(eq(galleryTemplates.status, query.status ?? "pending"))
    .orderBy(desc(galleryTemplates.createdAt))
    .limit(100);
  return c.json<{ items: OperatorGalleryItem[] }>({
    items: rows.map((row) => ({
      id: row.id,
      publicId: row.publicId,
      status: row.status,
      copy: {
        title: row.title,
        category: row.category,
        summary: row.summary,
        kind: row.kind,
        steps: row.steps,
      },
      uses: row.uses,
      reports: row.reports,
      createdAt: row.createdAt,
      reviewedAt: row.reviewedAt,
    })),
  });
});

const GALLERY_MOVES = {
  approve: { from: ["pending"], to: "approved", action: "gallery.approved" },
  reject: { from: ["pending"], to: "rejected", action: "gallery.rejected" },
  remove: { from: ["approved", "pending"], to: "removed", action: "gallery.removed" },
} as const;

for (const [verb, move] of Object.entries(GALLERY_MOVES)) {
  operator.post(`/gallery/:id/${verb}`, async (c) => {
    const body = await parseJson(c, operatorGalleryActionSchema);
    const id = idSchema.safeParse(c.req.param("id"));
    if (!id.success) throw apiError(404, "not_found");
    const db = getDb(c.env);
    const now = Date.now();
    const [row] = await db
      .select({
        id: galleryTemplates.id,
        teamId: galleryTemplates.teamId,
        status: galleryTemplates.status,
      })
      .from(galleryTemplates)
      .where(eq(galleryTemplates.id, id.data));
    if (!row) throw apiError(404, "not_found");
    if (!(move.from as readonly string[]).includes(row.status)) {
      throw apiError(409, "operator_gallery_wrong_status");
    }
    await db.batch([
      db
        .update(galleryTemplates)
        .set({ status: move.to, reviewedAt: now })
        .where(and(eq(galleryTemplates.id, row.id), eq(galleryTemplates.status, row.status))),
      db.insert(auditLog).values({
        ...teamAuditRow(row.teamId, move.action, { reason: body.reason }, now),
        targetKind: "gallery_template",
        targetId: row.id,
      }),
      db.insert(operatorAudit).values(
        operatorAuditRow(
          {
            operatorEmail: c.var.operator.email,
            action: move.action,
            teamId: row.teamId,
            target: row.id,
            detail: { reason: body.reason },
          },
          now,
        ),
      ),
    ]);
    log.info("Operator reviewed a gallery template", { operator: maskEmail(c.var.operator.email) });
    return c.json({ ok: true });
  });
}
