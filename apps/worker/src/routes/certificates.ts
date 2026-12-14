import {
  type Certificate,
  type CertificateDetailResponse,
  type CertificateFacts,
  type CertificateFactsResponse,
  certificateFactsQuerySchema,
  certificateSettingsFrom,
  certificateSettingsSchema,
  type CertificateSettings,
  type CertificatesResponse,
  issueCertificateRequestSchema,
  MAX_TASK_CANDIDATES,
  type PortfolioSettings,
  publicIdSchema,
  type PublicPortfolioResponse,
  handleSchema,
  TOP_SKILLS,
  updateCertificateRequestSchema,
  updatePortfolioRequestSchema,
  type VerifyResponse,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { inIds } from "../auth/access";
import { allowed, ensure, requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, certificates as certificatesTable, members, tasks, teams } from "../db/schema";
import { apiError, isUniqueViolation, parseJson, parseQuery } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

/** 16 random bytes as base64url: the 128 bits a public link carries (CLAUDE.md, step 2.11). */
export function newPublicId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

type CertificateRow = typeof certificatesTable.$inferSelect;

const certificateSelect = {
  row: certificatesTable,
  memberName: members.name,
};

const issuers = sql<string>`(SELECT name FROM members WHERE members.id = ${certificatesTable.issuedBy})`;

function toCertificate(
  row: CertificateRow,
  memberName: string,
  issuedBy: string,
  timeZone: string,
): Certificate {
  return {
    id: row.id,
    publicId: row.publicId,
    kind: row.kind,
    member: { id: row.memberId, name: memberName },
    roleTitle: row.roleTitle,
    fromDay: row.fromDay,
    toDay: row.toDay,
    summaryMd: row.summaryMd,
    facts: row.facts,
    issuedBy,
    issuedAt: row.issuedAt,
    issuedDay: zonedDay(row.issuedAt, timeZone),
    revokedAt: row.revokedAt,
    hiddenAt: row.hiddenAt,
  };
}

/** A member of this team who can hold a certificate: anyone but a guest, joined or gone. 404 otherwise. */
async function loadRecipient(db: Db, teamId: string, memberId: string) {
  const [member] = await db
    .select({
      id: members.id,
      name: members.name,
      role: members.role,
      endsOn: members.endsOn,
      createdAt: members.createdAt,
    })
    .from(members)
    .where(and(eq(members.teamId, teamId), eq(members.id, memberId), ne(members.role, "guest")));
  if (!member) throw apiError(404, "not_found");
  return member;
}

/**
 * What a certificate can say, from the member's real work between two days in the team's timezone: tasks they finished
 * that were approved (or marked done where nobody reviews), how many of those passed review on the first round, their
 * most used skills, and the tasks to choose from. Archived tasks don't count.
 */
async function factsFor(
  db: Db,
  teamId: string,
  memberId: string,
  span: { start: number; end: number },
) {
  const done = and(
    eq(tasks.teamId, teamId),
    eq(tasks.assigneeId, memberId),
    eq(tasks.status, "done"),
    isNull(tasks.archivedAt),
    sql`${tasks.doneAt} BETWEEN ${span.start} AND ${span.end}`,
  );
  const [[totals], skillRows, candidates] = await Promise.all([
    db
      .select({
        approved: sql<number>`count(*)`,
        firstTime: sql<number>`coalesce(sum(CASE WHEN ${tasks.acceptedFirstTime} = 1 THEN 1 ELSE 0 END), 0)`,
      })
      .from(tasks)
      .where(done),
    db.all<{ name: string; n: number }>(sql`
      SELECT s.name AS name, count(*) AS n
      FROM task_skills ts
      JOIN skills s ON s.id = ts.skill_id
      JOIN tasks t ON t.id = ts.task_id
      WHERE ts.team_id = ${teamId} AND t.team_id = ${teamId} AND t.assignee_id = ${memberId}
        AND t.status = 'done' AND t.archived_at IS NULL
        AND t.done_at BETWEEN ${span.start} AND ${span.end}
      GROUP BY s.id
      ORDER BY n DESC, s.name_key ASC, s.id ASC
      LIMIT ${TOP_SKILLS}
    `),
    db
      .select({ taskId: tasks.id, title: tasks.title, doneAt: tasks.doneAt })
      .from(tasks)
      .where(done)
      .orderBy(desc(tasks.doneAt), desc(tasks.id))
      .limit(MAX_TASK_CANDIDATES),
  ]);
  const facts: CertificateFacts = {
    tasksApproved: Number(totals?.approved ?? 0),
    firstTime: Number(totals?.firstTime ?? 0),
    topSkills: skillRows.map((s) => s.name),
    taskTitles: [],
  };
  return {
    facts,
    candidates: candidates.map((c) => ({
      taskId: c.taskId,
      title: c.title,
      doneAt: c.doneAt ?? 0,
    })),
  };
}

/** From the day they were added to the day they leave, or today if that is sooner. */
function defaultDays(
  auth: AuthContext,
  member: { createdAt: number; endsOn: number | null },
  now: number,
) {
  const tz = auth.team.timezone;
  const end = member.endsOn !== null && member.endsOn < now ? member.endsOn : now;
  return { fromDay: zonedDay(member.createdAt, tz), toDay: zonedDay(end, tz) };
}

async function loadSettings(db: Db, teamId: string): Promise<CertificateSettings> {
  const [row] = await db
    .select({ settings: teams.settings })
    .from(teams)
    .where(eq(teams.id, teamId));
  return certificateSettingsFrom(row?.settings.certificates);
}

/** A certificate of this team that the asker may see, or 404. */
async function loadCertificate(db: Db, auth: AuthContext, id: string) {
  const [found] = await db
    .select({ ...certificateSelect, issuedBy: issuers })
    .from(certificatesTable)
    .innerJoin(members, eq(members.id, certificatesTable.memberId))
    .where(and(eq(certificatesTable.teamId, auth.team.id), eq(certificatesTable.id, id)));
  if (!found) throw apiError(404, "not_found");
  await ensure(auth, "see_certificates", { memberId: found.row.memberId }, 404);
  return found;
}

const audit = (auth: AuthContext, action: string, target: string, at: number) => ({
  id: ulid(at),
  teamId: auth.team.id,
  actorId: auth.member.id,
  action,
  target,
  at,
});

/** `/api/certificates` (step 2.11). */
export const certificates = new Hono<AppEnv>();
const issuer = requireCan("issue_certificates");

/** The certificates the asker may see: the whole team's for owners and admins, otherwise their own. */
certificates.get("/", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const everyone = await allowed(auth, "issue_certificates");
  const rows = await db
    .select({ ...certificateSelect, issuedBy: issuers })
    .from(certificatesTable)
    .innerJoin(members, eq(members.id, certificatesTable.memberId))
    .where(
      and(
        eq(certificatesTable.teamId, auth.team.id),
        everyone ? undefined : eq(certificatesTable.memberId, auth.member.id),
      ),
    )
    .orderBy(desc(certificatesTable.issuedAt), desc(certificatesTable.id));
  return c.json<CertificatesResponse>({
    certificates: rows.map((r) =>
      toCertificate(r.row, r.memberName, r.issuedBy, auth.team.timezone),
    ),
  });
});

certificates.get("/settings", issuer, async (c) =>
  c.json<CertificateSettings>(await loadSettings(getDb(c.env), c.var.auth.team.id)),
);

certificates.put("/settings", issuer, async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, certificateSettingsSchema.strict());
  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    db
      .update(teams)
      .set({
        settings: sql`json_set(${teams.settings}, '$.certificates', json(${JSON.stringify(body)}))`,
      })
      .where(eq(teams.id, auth.team.id)),
    db.insert(auditLog).values(audit(auth, "certificates.settings_changed", "", now)),
  ]);
  return c.json<CertificateSettings>(body);
});

/** What TishU can say about a member, before anything is issued. Nothing is saved. */
certificates.get("/facts", issuer, async (c) => {
  const auth = c.var.auth;
  const query = parseQuery(c, certificateFactsQuerySchema);
  const db = getDb(c.env);
  const member = await loadRecipient(db, auth.team.id, query.memberId);
  const days = defaultDays(auth, member, Date.now());
  const fromDay = query.fromDay ?? days.fromDay;
  const toDay = query.toDay ?? (days.toDay < fromDay ? fromDay : days.toDay);
  if (toDay < fromDay) throw apiError(400, "bad_request");
  const span = spanOf(fromDay, toDay, auth.team.timezone);
  const { facts, candidates } = await factsFor(db, auth.team.id, member.id, span);
  return c.json<CertificateFactsResponse>({
    member: { id: member.id, name: member.name },
    fromDay,
    toDay,
    facts,
    candidates,
  });
});

const spanOf = (fromDay: string, toDay: string, tz: string) => ({
  start: zonedDaySpan(fromDay, tz).start,
  end: zonedDaySpan(toDay, tz).end,
});

/** Issue: the facts are worked out again here, never taken from the request, and the chosen tasks must be among them. */
certificates.post("/", issuer, async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, issueCertificateRequestSchema);
  const db = getDb(c.env);
  const member = await loadRecipient(db, auth.team.id, body.memberId);
  const span = spanOf(body.fromDay, body.toDay, auth.team.timezone);
  const { facts } = await factsFor(db, auth.team.id, member.id, span);

  let taskTitles: string[] = [];
  if (body.taskIds.length > 0) {
    const picked = await db
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .where(
        and(
          eq(tasks.teamId, auth.team.id),
          eq(tasks.assigneeId, member.id),
          eq(tasks.status, "done"),
          isNull(tasks.archivedAt),
          sql`${tasks.doneAt} BETWEEN ${span.start} AND ${span.end}`,
          inIds(tasks.id, body.taskIds),
        ),
      );
    if (picked.length !== body.taskIds.length) throw apiError(400, "bad_tasks");
    const titleOf = new Map(picked.map((t) => [t.id, t.title]));
    taskTitles = body.taskIds.map((id) => titleOf.get(id) ?? "");
  }

  const now = Date.now();
  const id = ulid(now);
  const publicId = newPublicId();
  await db.batch([
    db.insert(certificatesTable).values({
      id,
      publicId,
      teamId: auth.team.id,
      memberId: member.id,
      kind: body.kind,
      roleTitle: body.roleTitle,
      fromDay: body.fromDay,
      toDay: body.toDay,
      summaryMd: body.summaryMd,
      facts: { ...facts, taskTitles },
      issuedBy: auth.member.id,
      issuedAt: now,
    }),
    db.insert(auditLog).values(audit(auth, "certificate.issued", id, now)),
  ]);
  return c.json({ id, publicId }, 201);
});

certificates.get("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const found = await loadCertificate(db, auth, c.req.param("id"));
  return c.json<CertificateDetailResponse>({
    certificate: toCertificate(found.row, found.memberName, found.issuedBy, auth.team.timezone),
    team: { name: auth.team.name },
    settings: await loadSettings(db, auth.team.id),
  });
});

/** Revoking can't be undone: the verify page says "revoked" from now on and the portfolio drops it. */
certificates.post("/:id/revoke", issuer, async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const found = await loadCertificate(db, auth, c.req.param("id"));
  if (found.row.revokedAt === null) {
    const now = Date.now();
    await db.batch([
      db
        .update(certificatesTable)
        .set({ revokedAt: now })
        .where(and(eq(certificatesTable.id, found.row.id), isNull(certificatesTable.revokedAt))),
      db.insert(auditLog).values(audit(auth, "certificate.revoked", found.row.id, now)),
    ]);
  }
  return c.json({ ok: true });
});

/** Hide it from the portfolio, or show fewer of its task titles. Titles can only be taken away, never added. */
certificates.patch("/:id", issuer, async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateCertificateRequestSchema);
  const db = getDb(c.env);
  const found = await loadCertificate(db, auth, c.req.param("id"));
  const current = found.row.facts.taskTitles;
  if (body.taskTitles && !body.taskTitles.every((t) => current.includes(t))) {
    throw apiError(400, "bad_tasks");
  }
  const now = Date.now();
  await db.batch([
    db
      .update(certificatesTable)
      .set({
        ...(body.hidden !== undefined && {
          hiddenAt: body.hidden ? (found.row.hiddenAt ?? now) : null,
        }),
        ...(body.taskTitles && {
          facts: {
            ...found.row.facts,
            taskTitles: current.filter((t) => body.taskTitles?.includes(t)),
          },
        }),
      })
      .where(eq(certificatesTable.id, found.row.id)),
    db.insert(auditLog).values(audit(auth, "certificate.changed", found.row.id, now)),
  ]);
  return c.json({ ok: true });
});

/** `/api/portfolio` (step 2.11): the asker's own public page. Nobody else can turn it on or off. */
export const portfolio = new Hono<AppEnv>();

portfolio.get("/", async (c) => {
  const auth = c.var.auth;
  await ensure(auth, "manage_portfolio", { memberId: auth.member.id }, 404);
  const [row] = await getDb(c.env)
    .select({
      handle: members.portfolioHandle,
      on: members.portfolioOn,
      indexable: members.portfolioIndexable,
    })
    .from(members)
    .where(and(eq(members.teamId, auth.team.id), eq(members.id, auth.member.id)));
  return c.json<PortfolioSettings>({
    handle: row?.handle ?? null,
    on: row?.on === true,
    indexable: row?.indexable === true,
  });
});

portfolio.put("/", async (c) => {
  const auth = c.var.auth;
  await ensure(auth, "manage_portfolio", { memberId: auth.member.id }, 404);
  const body = await parseJson(c, updatePortfolioRequestSchema);
  const db = getDb(c.env);
  try {
    await db
      .update(members)
      .set({
        portfolioHandle: body.handle,
        portfolioOn: body.on,
        portfolioIndexable: body.indexable,
      })
      .where(and(eq(members.teamId, auth.team.id), eq(members.id, auth.member.id)));
  } catch (error) {
    if (isUniqueViolation(error)) throw apiError(409, "handle_taken");
    throw error;
  }
  return c.json<PortfolioSettings>(body);
});

/**
 * `/api/public` (step 2.11): the only team data anyone can read signed out. Both answers are rate limited (index.ts),
 * carry no email addresses, and give the same 404 for an id or handle that is wrong, revoked, hidden or turned off.
 */
export const publicPages = new Hono<AppEnv>();

publicPages.get("/verify/:publicId", async (c) => {
  const parsed = publicIdSchema.safeParse(c.req.param("publicId"));
  if (!parsed.success) throw apiError(404, "not_found");
  const [found] = await getDb(c.env)
    .select({
      team: teams.name,
      timeZone: teams.timezone,
      name: members.name,
      kind: certificatesTable.kind,
      roleTitle: certificatesTable.roleTitle,
      fromDay: certificatesTable.fromDay,
      toDay: certificatesTable.toDay,
      issuedAt: certificatesTable.issuedAt,
      revokedAt: certificatesTable.revokedAt,
    })
    .from(certificatesTable)
    .innerJoin(members, eq(members.id, certificatesTable.memberId))
    .innerJoin(teams, eq(teams.id, certificatesTable.teamId))
    .where(eq(certificatesTable.publicId, parsed.data));
  if (!found) throw apiError(404, "not_found");
  const { revokedAt, timeZone, ...rest } = found;
  return c.json<VerifyResponse>({
    ...rest,
    issuedDay: zonedDay(found.issuedAt, timeZone),
    status: revokedAt === null ? "valid" : "revoked",
  });
});

/** A portfolio whose owner turned it on and who is still, or was, a member: not one whose access was revoked. */
export async function findPortfolio(db: Db, handle: string) {
  const parsed = handleSchema.safeParse(handle);
  if (!parsed.success) return null;
  const [owner] = await db
    .select({
      id: members.id,
      teamId: members.teamId,
      name: members.name,
      team: teams.name,
      indexable: members.portfolioIndexable,
    })
    .from(members)
    .innerJoin(teams, eq(teams.id, members.teamId))
    .where(
      and(
        eq(members.portfolioHandle, parsed.data),
        eq(members.portfolioOn, true),
        inArray(members.status, ["active", "ended"]),
        ne(members.role, "guest"),
      ),
    );
  return owner ?? null;
}

publicPages.get("/portfolio/:handle", async (c) => {
  const db = getDb(c.env);
  const owner = await findPortfolio(db, c.req.param("handle"));
  if (!owner) throw apiError(404, "not_found");
  const items = await db
    .select({
      publicId: certificatesTable.publicId,
      kind: certificatesTable.kind,
      roleTitle: certificatesTable.roleTitle,
      fromDay: certificatesTable.fromDay,
      toDay: certificatesTable.toDay,
      issuedAt: certificatesTable.issuedAt,
      facts: certificatesTable.facts,
    })
    .from(certificatesTable)
    .where(
      and(
        eq(certificatesTable.teamId, owner.teamId),
        eq(certificatesTable.memberId, owner.id),
        isNull(certificatesTable.revokedAt),
        isNull(certificatesTable.hiddenAt),
      ),
    )
    .orderBy(asc(certificatesTable.issuedAt), asc(certificatesTable.id));
  return c.json<PublicPortfolioResponse>({
    name: owner.name,
    team: owner.team,
    indexable: owner.indexable === true,
    items: items.map(({ facts, ...item }) => ({ ...item, taskTitles: facts.taskTitles })),
  });
});
