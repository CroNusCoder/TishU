import {
  acceptApplicantRequestSchema,
  type Applicant,
  APPLICANT_RETENTION_MS,
  type ApplicantStatus,
  APPLICANT_STATUSES,
  APPLICATIONS_PER_OPENING_PER_DAY,
  applyRequestSchema,
  editOpeningRequestSchema,
  idSchema,
  MAX_OPEN_OPENINGS,
  type Opening,
  openingInputSchema,
  type PublicOpening,
  APPLICANT_RETENTION_DAYS,
  TRIAL_DAYS,
  zonedDay,
} from "@tishu/shared";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { ulid } from "ulid";
import { requireCan } from "../auth/permissions";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import { applicants, auditLog, openings, projects, tasks, teams, templates } from "../db/schema";
import { applicantDeclinedEmail, trialInviteEmail } from "../email/messages";
import { mailerFor, sendEmail } from "../email/send";
import { apiError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import { clientIp } from "../lib/rate-limit";
import { deleteApplicants } from "../lib/trials";
import { runtimeFor } from "../notify";
import { createTasksFrom, DEFAULT_DUE_TIME } from "../templates";
import type { AppEnv, AuthContext } from "../types";
import { addMember } from "./members";

const HOUR_MS = 60 * 60 * 1000;

/** On top of the per-IP binding every public route has: a person applies a few times at most. */
export const applyIpRule = (ip: string): ThrottleRule => ({
  key: `apply:ip:${ip}`,
  limit: 10,
  windowMs: HOUR_MS,
});

/** A ceiling per opening, so a flood from many addresses can't bury the real applicants. */
export const applyOpeningRule = (publicId: string): ThrottleRule => ({
  key: `apply:opening:${publicId}`,
  limit: APPLICATIONS_PER_OPENING_PER_DAY,
  windowMs: 24 * HOUR_MS,
});

/** 16 random bytes, base64url: the public address of an opening. */
function newPublicId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const audit = (
  db: Db,
  auth: Pick<AuthContext, "team" | "member">,
  action: string,
  targetKind: string,
  targetId: string,
  at: number,
  detail?: Record<string, unknown>,
) =>
  db.insert(auditLog).values({
    id: ulid(at),
    teamId: auth.team.id,
    actorId: auth.member.id,
    action,
    targetKind,
    targetId,
    ...(detail && { detail }),
    at,
  });

const parsedId = (raw: string | undefined) => {
  const id = idSchema.safeParse(raw);
  if (!id.success) throw apiError(404, "not_found");
  return id.data;
};

async function findOpening(db: Db, teamId: string, raw: string | undefined) {
  const [row] = await db
    .select()
    .from(openings)
    .where(and(eq(openings.id, parsedId(raw)), eq(openings.teamId, teamId)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

async function findApplicant(db: Db, teamId: string, raw: string | undefined) {
  const [row] = await db
    .select({ applicant: applicants, opening: openings })
    .from(applicants)
    .innerJoin(openings, eq(openings.id, applicants.openingId))
    .where(and(eq(applicants.id, parsedId(raw)), eq(applicants.teamId, teamId)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** A template and project picked for trials must be this team's and in use. */
async function checkTrialSetup(
  db: Db,
  teamId: string,
  templateId: string | null,
  projectId: string | null,
) {
  if (templateId !== null && projectId === null) throw apiError(400, "trial_needs_project");
  // Gate E: the project is checked even without a template, since it is still shown and used on acceptance.
  const [[template], [project]] = await db.batch([
    db
      .select({ id: templates.id })
      .from(templates)
      .where(
        and(
          eq(templates.id, templateId ?? ""),
          eq(templates.teamId, teamId),
          isNull(templates.archivedAt),
        ),
      ),
    db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, projectId ?? ""),
          eq(projects.teamId, teamId),
          isNull(projects.archivedAt),
        ),
      ),
  ]);
  if ((templateId !== null && !template) || (projectId !== null && !project)) {
    throw apiError(400, "bad_request");
  }
}

async function loadOpenings(db: Db, teamId: string, onlyId?: string): Promise<Opening[]> {
  const where = onlyId
    ? and(eq(openings.teamId, teamId), eq(openings.id, onlyId))
    : eq(openings.teamId, teamId);
  const [rows, counts] = await db.batch([
    db
      .select({
        opening: openings,
        // Aliased: inside a batch, a second column named "title" would shift every field (src/db/client.ts).
        templateTitle: sql<string | null>`${templates.title}`.as("trial_template_title"),
        projectName: sql<string | null>`${projects.name}`.as("project_name"),
      })
      .from(openings)
      // Gate E: both joins stay inside the team, so a stray id can never show another team's name.
      .leftJoin(
        templates,
        and(eq(templates.id, openings.trialTemplateId), eq(templates.teamId, openings.teamId)),
      )
      .leftJoin(
        projects,
        and(eq(projects.id, openings.projectId), eq(projects.teamId, openings.teamId)),
      )
      .where(where)
      .orderBy(desc(openings.createdAt)),
    db
      .select({ openingId: applicants.openingId, status: applicants.status, n: count() })
      .from(applicants)
      .where(
        onlyId
          ? and(eq(applicants.teamId, teamId), eq(applicants.openingId, onlyId))
          : eq(applicants.teamId, teamId),
      )
      .groupBy(applicants.openingId, applicants.status),
  ]);
  return rows.map(({ opening, templateTitle, projectName }) => {
    const byStatus = Object.fromEntries(APPLICANT_STATUSES.map((s) => [s, 0])) as Record<
      ApplicantStatus,
      number
    >;
    for (const row of counts) if (row.openingId === opening.id) byStatus[row.status] = row.n;
    return {
      id: opening.id,
      publicId: opening.publicId,
      title: opening.title,
      descriptionMd: opening.descriptionMd,
      questions: opening.questions,
      trialTemplateId: opening.trialTemplateId,
      trialTemplateTitle: templateTitle,
      projectId: opening.projectId,
      projectName,
      open: opening.open,
      counts: byStatus,
      createdAt: opening.createdAt,
    };
  });
}

async function loadApplicants(
  db: Db,
  teamId: string,
  where: { openingId: string } | { id: string },
): Promise<Applicant[]> {
  const rows = await db
    .select({ applicant: applicants, taskStatus: tasks.status })
    .from(applicants)
    .leftJoin(tasks, and(eq(tasks.id, applicants.trialTaskId), eq(tasks.teamId, teamId)))
    .where(
      and(
        eq(applicants.teamId, teamId),
        "openingId" in where
          ? eq(applicants.openingId, where.openingId)
          : eq(applicants.id, where.id),
      ),
    )
    .orderBy(desc(applicants.createdAt))
    .limit(500);
  return rows.map(({ applicant, taskStatus }) => ({
    id: applicant.id,
    openingId: applicant.openingId,
    name: applicant.name,
    email: applicant.email,
    answers: applicant.answers,
    status: applicant.status,
    trialTaskId: applicant.trialTaskId,
    trialTaskStatus: applicant.status === "trial" ? (taskStatus ?? null) : null,
    memberId: applicant.memberId,
    createdAt: applicant.createdAt,
    deleteAt: applicant.status === "accepted" ? null : applicant.createdAt + APPLICANT_RETENTION_MS,
  }));
}

async function oneApplicant(db: Db, teamId: string, id: string) {
  const [row] = await loadApplicants(db, teamId, { id });
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** `/api/hiring`: openings and applicants, for owners and admins. */
export const hiring = new Hono<AppEnv>();
hiring.use("*", requireCan("manage_hiring"));

hiring.get("/openings", async (c) => {
  const db = getDb(c.env);
  return c.json({ openings: await loadOpenings(db, c.var.auth.team.id) });
});

hiring.post("/openings", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, openingInputSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await checkTrialSetup(db, auth.team.id, body.trialTemplateId, body.projectId);
  const [open] = await db
    .select({ n: count() })
    .from(openings)
    .where(and(eq(openings.teamId, auth.team.id), eq(openings.open, true)));
  if ((open?.n ?? 0) >= MAX_OPEN_OPENINGS) throw apiError(409, "too_many_openings");

  const id = ulid(now);
  await db.batch([
    db.insert(openings).values({
      id,
      teamId: auth.team.id,
      publicId: newPublicId(),
      title: body.title,
      descriptionMd: body.descriptionMd,
      questions: body.questions,
      trialTemplateId: body.trialTemplateId,
      projectId: body.projectId,
      createdBy: auth.member.id,
      createdAt: now,
    }),
    audit(db, auth, "opening.created", "opening", id, now),
  ]);
  const [opening] = await loadOpenings(db, auth.team.id, id);
  return c.json({ opening }, 201);
});

hiring.patch("/openings/:id", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, editOpeningRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const current = await findOpening(db, auth.team.id, c.req.param("id"));
  const next = {
    title: body.title ?? current.title,
    descriptionMd: body.descriptionMd ?? current.descriptionMd,
    questions: body.questions ?? current.questions,
    trialTemplateId:
      body.trialTemplateId !== undefined ? body.trialTemplateId : current.trialTemplateId,
    projectId: body.projectId !== undefined ? body.projectId : current.projectId,
    open: body.open ?? current.open,
  };
  if (body.trialTemplateId !== undefined || body.projectId !== undefined) {
    await checkTrialSetup(db, auth.team.id, next.trialTemplateId, next.projectId);
  }
  if (next.open && !current.open) {
    const [open] = await db
      .select({ n: count() })
      .from(openings)
      .where(and(eq(openings.teamId, auth.team.id), eq(openings.open, true)));
    if ((open?.n ?? 0) >= MAX_OPEN_OPENINGS) throw apiError(409, "too_many_openings");
  }
  await db.batch([
    db
      .update(openings)
      .set(next)
      .where(and(eq(openings.id, current.id), eq(openings.teamId, auth.team.id))),
    audit(db, auth, "opening.edited", "opening", current.id, now, {
      fields: Object.keys(body),
    }),
  ]);
  const [opening] = await loadOpenings(db, auth.team.id, current.id);
  return c.json({ opening });
});

hiring.get("/openings/:id/applicants", async (c) => {
  const db = getDb(c.env);
  const opening = await findOpening(db, c.var.auth.team.id, c.req.param("id"));
  return c.json({
    applicants: await loadApplicants(db, c.var.auth.team.id, { openingId: opening.id }),
  });
});

/** "Send trial": makes the trial task from the template's first step and emails the applicant. */
hiring.post("/applicants/:id/trial", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const { applicant, opening } = await findApplicant(db, auth.team.id, c.req.param("id"));
  if (applicant.status !== "new") throw apiError(409, "status_not_allowed");
  if (!opening.trialTemplateId || !opening.projectId) throw apiError(409, "no_trial_task");
  await checkTrialSetup(db, auth.team.id, opening.trialTemplateId, opening.projectId);
  const [template] = await db
    .select()
    .from(templates)
    .where(and(eq(templates.id, opening.trialTemplateId), eq(templates.teamId, auth.team.id)));
  const first = template?.steps[0];
  if (!template || !first) throw apiError(409, "no_trial_task");

  // Claimed first, so two clicks can't make two tasks.
  const claimed = await db
    .update(applicants)
    .set({ status: "trial" })
    .where(and(eq(applicants.id, applicant.id), eq(applicants.status, "new")))
    .returning({ id: applicants.id });
  if (claimed.length === 0) throw apiError(409, "status_not_allowed");

  let taskId: string | undefined;
  try {
    const made = await createTasksFrom(
      runtimeFor(c),
      {
        id: template.id,
        teamId: auth.team.id,
        title: template.title,
        // Nobody on the team is assigned: the applicant does it, through their trial pass.
        steps: [
          {
            dayOffset: TRIAL_DAYS,
            title: first.title,
            ...(first.description && { description: first.description }),
            ...(first.checklist && { checklist: first.checklist }),
            ...(first.guideId && { guideId: first.guideId }),
          },
        ],
      },
      {
        projectId: opening.projectId,
        startDay: zonedDay(now, auth.team.timezone),
        time: DEFAULT_DUE_TIME,
        timeZone: auth.team.timezone,
        createdBy: auth.member.id,
        actor: { id: auth.member.id, name: auth.member.name, via: auth.via },
      },
      now,
    );
    taskId = made.taskIds[0];
  } catch (error) {
    await db.update(applicants).set({ status: "new" }).where(eq(applicants.id, applicant.id));
    throw error;
  }
  if (!taskId) throw apiError(503, "trial_not_created");

  await db.batch([
    db.update(applicants).set({ trialTaskId: taskId }).where(eq(applicants.id, applicant.id)),
    audit(db, auth, "applicant.trial_sent", "applicant", applicant.id, now, { taskId }),
  ]);

  const mailer = mailerFor(c.env);
  let emailed: boolean | undefined;
  if (mailer) {
    const status = await sendEmail(
      db,
      mailer.config,
      mailer.sender,
      {
        teamId: auth.team.id,
        memberId: null,
        to: applicant.email,
        kind: "trial_invite",
        message: trialInviteEmail({
          teamName: auth.team.name,
          openingTitle: opening.title,
          appOrigin: mailer.config.appOrigin,
          email: applicant.email,
        }),
      },
      now,
    );
    emailed = status === "sent";
  }
  return c.json({
    applicant: await oneApplicant(db, auth.team.id, applicant.id),
    ...(emailed !== undefined && { emailed }),
  });
});

/** "Accept": the applicant becomes an invited member, as "Add person" would make them. They're kept from then on. */
hiring.post("/applicants/:id/accept", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, acceptApplicantRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const { applicant } = await findApplicant(db, auth.team.id, c.req.param("id"));
  if (applicant.status !== "new" && applicant.status !== "trial") {
    throw apiError(409, "status_not_allowed");
  }
  const { memberId, emailed } = await addMember(
    c.env,
    db,
    auth,
    {
      name: applicant.name,
      email: applicant.email,
      role: body.role,
      projectIds: body.projectIds,
      endsOn: body.endsOn,
      playbookId: body.playbookId,
    },
    now,
    (newMemberId) => [
      db
        .update(applicants)
        .set({ status: "accepted", memberId: newMemberId, decidedAt: now })
        .where(and(eq(applicants.id, applicant.id), eq(applicants.teamId, auth.team.id))),
      ...(applicant.trialTaskId
        ? [
            db
              .update(tasks)
              .set({ archivedAt: now, updatedAt: now })
              .where(
                and(
                  eq(tasks.id, applicant.trialTaskId),
                  eq(tasks.teamId, auth.team.id),
                  isNull(tasks.archivedAt),
                ),
              ),
          ]
        : []),
      audit(db, auth, "applicant.accepted", "applicant", applicant.id, now, {
        memberId: newMemberId,
      }),
    ],
  );
  return c.json({
    applicant: await oneApplicant(db, auth.team.id, applicant.id),
    memberId,
    ...(emailed !== undefined && { emailed }),
  });
});

/** "Decline": a short, polite email, and the application is deleted with the rest after the retention period. */
hiring.post("/applicants/:id/decline", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const { applicant, opening } = await findApplicant(db, auth.team.id, c.req.param("id"));
  if (applicant.status !== "new" && applicant.status !== "trial") {
    throw apiError(409, "status_not_allowed");
  }
  await db.batch([
    db
      .update(applicants)
      .set({ status: "declined", decidedAt: now })
      .where(and(eq(applicants.id, applicant.id), eq(applicants.teamId, auth.team.id))),
    ...(applicant.trialTaskId
      ? [
          db
            .update(tasks)
            .set({ archivedAt: now, updatedAt: now })
            .where(
              and(
                eq(tasks.id, applicant.trialTaskId),
                eq(tasks.teamId, auth.team.id),
                isNull(tasks.archivedAt),
              ),
            ),
        ]
      : []),
    audit(db, auth, "applicant.declined", "applicant", applicant.id, now),
  ]);
  const mailer = mailerFor(c.env);
  let emailed: boolean | undefined;
  if (mailer) {
    const status = await sendEmail(
      db,
      mailer.config,
      mailer.sender,
      {
        teamId: auth.team.id,
        memberId: null,
        to: applicant.email,
        kind: "applicant_declined",
        message: applicantDeclinedEmail({ teamName: auth.team.name, openingTitle: opening.title }),
      },
      now,
    );
    emailed = status === "sent";
  }
  return c.json({
    applicant: await oneApplicant(db, auth.team.id, applicant.id),
    ...(emailed !== undefined && { emailed }),
  });
});

/** Deletes an application now, without waiting for the retention period. Accepted ones are members: not here. */
hiring.delete("/applicants/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const { applicant } = await findApplicant(db, auth.team.id, c.req.param("id"));
  if (applicant.status === "accepted") throw apiError(409, "status_not_allowed");
  await deleteApplicants(db, [applicant], now);
  await audit(db, auth, "applicant.deleted", "applicant", applicant.id, now);
  return c.json({ ok: true });
});

async function findOpenOpening(db: Db, raw: string) {
  if (raw.length > 64) throw apiError(404, "not_found");
  const [row] = await db
    .select({ opening: openings, teamName: teams.name })
    .from(openings)
    .innerJoin(teams, eq(teams.id, openings.teamId))
    .where(
      and(
        eq(openings.publicId, raw),
        eq(openings.open, true),
        // Gate E: a suspended team, or one closing down, takes no applicants.
        isNull(teams.suspendedAt),
        isNull(teams.deletionDueAt),
      ),
    );
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** `GET /api/public/openings/:publicId`: the public page. Only open openings; closed ones are a 404. */
export async function publicOpening(c: Context<AppEnv>) {
  const { opening, teamName } = await findOpenOpening(getDb(c.env), c.req.param("publicId") ?? "");
  return c.json<{ opening: PublicOpening }>({
    opening: {
      publicId: opening.publicId,
      teamName,
      title: opening.title,
      descriptionMd: opening.descriptionMd,
      questions: opening.questions,
      hasTrial: opening.trialTemplateId !== null,
      retentionDays: APPLICANT_RETENTION_DAYS,
    },
  });
}

/**
 * `POST /api/public/openings/:publicId/apply`. Needs no sign-in, so it is limited per address and per opening, has a
 * honeypot, and answers the same whether the application was new, a repeat, or caught by the honeypot.
 */
export async function applyToOpening(c: Context<AppEnv>) {
  const db = getDb(c.env);
  const now = Date.now();
  const publicId = (c.req.param("publicId") ?? "").slice(0, 64);
  // Counted before the body is read, so a flood of bad requests uses up the limit too.
  const [ipOk, openingOk] = await Promise.all([
    takeAttempt(db, applyIpRule(clientIp(c)), now),
    takeAttempt(db, applyOpeningRule(publicId), now),
  ]);
  if (!ipOk || !openingOk) {
    c.header("retry-after", String(HOUR_MS / 1000));
    return c.json({ error: "rate_limited" }, 429);
  }
  const body = await parseJson(c, applyRequestSchema);
  const { opening } = await findOpenOpening(db, publicId);
  if (body.website) {
    // The honeypot: only a bot fills a field people can't see. It gets the same answer and nothing is kept.
    log.info("Application honeypot caught a submission");
    return c.json({ ok: true as const });
  }
  if (body.answers.length > opening.questions.length) throw apiError(400, "bad_request");
  await db
    .insert(applicants)
    .values({
      id: ulid(now),
      teamId: opening.teamId,
      openingId: opening.id,
      name: body.name,
      email: body.email,
      answers: opening.questions.map((question, index) => ({
        question,
        answer: body.answers[index] ?? "",
      })),
      createdAt: now,
    })
    // Applying twice keeps the first; the answer doesn't say which happened.
    .onConflictDoNothing({ target: [applicants.openingId, applicants.email] });
  return c.json({ ok: true as const });
}

/** Used by tests and the trial routes: the applicants on trial for one address, across teams. */
export async function trialsFor(db: Db, email: string) {
  return db
    .select({ applicant: applicants, opening: openings, teamName: teams.name })
    .from(applicants)
    .innerJoin(openings, eq(openings.id, applicants.openingId))
    .innerJoin(teams, eq(teams.id, applicants.teamId))
    .where(
      and(
        eq(applicants.email, email.toLowerCase()),
        eq(applicants.status, "trial"),
        isNull(teams.suspendedAt),
        isNull(teams.deletionDueAt),
      ),
    )
    .limit(20);
}
