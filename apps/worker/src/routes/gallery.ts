import {
  type GalleryCopy,
  galleryListQuerySchema,
  type GalleryListResponse,
  galleryPublicIdSchema,
  type GalleryStep,
  type GallerySubmission,
  type GalleryTemplateResponse,
  GUIDE_BODY_MAX_BYTES,
  idSchema,
  makeScrubber,
  MAX_PENDING_GALLERY,
  MAX_STEP_DESCRIPTION,
  submitGalleryRequestSchema,
} from "@tishu/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { ulid } from "ulid";
import { requireCan } from "../auth/permissions";
import { takeAttempt } from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  galleryTemplates,
  guides,
  guideVersions,
  members,
  projects,
  teams,
  type TemplateStep,
  templates,
} from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { clientIp } from "../lib/rate-limit";
import { canWriteGuide } from "../lib/guides";
import { replaceGuideInSearch } from "../search";
import { auditSource, type AppEnv, type AuthContext } from "../types";

/** The public copy is scrubbed and stored in one request with 10 ms of CPU, so it has a size limit. */
export const GALLERY_COPY_MAX_BYTES = 200 * 1024;

/** 16 random bytes, base64url. */
function newPublicId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function findTemplate(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(templates)
    .where(
      and(eq(templates.id, id.data), eq(templates.teamId, teamId), isNull(templates.archivedAt)),
    );
  if (!row) throw apiError(404, "not_found");
  return row;
}

/**
 * Builds exactly what will be public: titles, steps, checklists and guide text, with every name of the team's people,
 * projects and the team itself replaced, links and contact details removed, and no ids. Assignees, projects, prompts,
 * skills, repeats and playbook roles are left out entirely.
 */
async function buildCopy(
  db: Db,
  auth: AuthContext,
  template: typeof templates.$inferSelect,
  input: { category: GalleryCopy["category"]; summary: string },
): Promise<GalleryCopy> {
  const teamId = auth.team.id;
  const guideIds = [...new Set(template.steps.flatMap((s) => (s.guideId ? [s.guideId] : [])))];
  const [people, projectRows, guideRows] = await Promise.all([
    db.select({ name: members.name }).from(members).where(eq(members.teamId, teamId)),
    db.select({ name: projects.name }).from(projects).where(eq(projects.teamId, teamId)),
    guideIds.length === 0
      ? []
      : db
          .select({ id: guides.id, title: guides.title, bodyMd: guides.bodyMd })
          .from(guides)
          .where(
            and(eq(guides.teamId, teamId), inArray(guides.id, guideIds), isNull(guides.archivedAt)),
          ),
  ]);
  const scrub = makeScrubber({
    people: people.map((p) => p.name),
    projects: projectRows.map((p) => p.name),
    team: [auth.team.name],
  });
  const guideById = new Map(guideRows.map((g) => [g.id, g]));
  const steps: GalleryStep[] = template.steps.map((step) => {
    const guide = step.guideId ? guideById.get(step.guideId) : undefined;
    const description = step.description?.trim() ? scrub(step.description) : null;
    return {
      dayOffset: step.dayOffset,
      title: scrub(step.title),
      description,
      checklist: (step.checklist ?? []).map(scrub),
      guide: guide ? { title: scrub(guide.title), bodyMd: scrub(guide.bodyMd) } : null,
    };
  });
  return {
    title: scrub(template.title),
    category: input.category,
    summary: scrub(input.summary),
    kind: template.playbookRole ? "playbook" : "template",
    steps,
  };
}

function checkSize(copy: GalleryCopy) {
  if (new TextEncoder().encode(JSON.stringify(copy)).length > GALLERY_COPY_MAX_BYTES) {
    throw apiError(413, "gallery_too_large");
  }
}

const submission = (row: typeof galleryTemplates.$inferSelect): GallerySubmission => ({
  id: row.id,
  publicId: row.publicId,
  title: row.title,
  category: row.category,
  status: row.status,
  uses: row.uses,
  createdAt: row.createdAt,
  reviewedAt: row.reviewedAt,
});

const auditRow = (
  auth: AuthContext,
  action: string,
  targetId: string,
  now: number,
  detail: Record<string, unknown>,
): typeof auditLog.$inferInsert => ({
  id: ulid(now),
  teamId: auth.team.id,
  actorId: auth.member.id,
  source: auditSource(auth),
  action,
  targetKind: "gallery_template",
  targetId,
  detail,
  at: now,
});

/** Step 5.11: sending templates to the public gallery, and copying from it. Signed in. */
export const gallery = new Hono<AppEnv>();

gallery.post("/preview", requireCan("submit_to_gallery"), async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, submitGalleryRequestSchema);
  const db = getDb(c.env);
  const template = await findTemplate(db, auth.team.id, body.templateId);
  const copy = await buildCopy(db, auth, template, body);
  checkSize(copy);
  return c.json({ copy });
});

gallery.post("/", requireCan("submit_to_gallery"), async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, submitGalleryRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const template = await findTemplate(db, auth.team.id, body.templateId);
  const [waiting] = await db
    .select({ n: sql<number>`count(*)` })
    .from(galleryTemplates)
    .where(and(eq(galleryTemplates.teamId, auth.team.id), eq(galleryTemplates.status, "pending")));
  if ((waiting?.n ?? 0) >= MAX_PENDING_GALLERY) throw apiError(409, "too_many_pending");
  // Built again here, never taken from the client: what is stored is what the preview showed.
  const copy = await buildCopy(db, auth, template, body);
  checkSize(copy);
  const row = {
    id: ulid(now),
    teamId: auth.team.id,
    publicId: newPublicId(),
    sourceTemplateId: template.id,
    title: copy.title,
    category: copy.category,
    summary: copy.summary,
    kind: copy.kind,
    steps: copy.steps,
    status: "pending" as const,
    submittedBy: auth.member.id,
    createdAt: now,
    reviewedAt: null,
    uses: 0,
    reports: 0,
  };
  await db.batch([
    db.insert(galleryTemplates).values(row),
    db
      .insert(auditLog)
      .values(auditRow(auth, "gallery.submitted", row.id, now, { templateId: template.id })),
  ]);
  return c.json({ submission: submission(row) }, 201);
});

gallery.get("/mine", requireCan("submit_to_gallery"), async (c) => {
  const db = getDb(c.env);
  const rows = await db
    .select()
    .from(galleryTemplates)
    .where(eq(galleryTemplates.teamId, c.var.auth.team.id))
    .orderBy(desc(galleryTemplates.createdAt))
    .limit(50);
  return c.json({ submissions: rows.map(submission) });
});

gallery.post("/:id/withdraw", requireCan("submit_to_gallery"), async (c) => {
  const auth = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) throw apiError(404, "not_found");
  const db = getDb(c.env);
  const now = Date.now();
  const [row] = await db
    .select({ id: galleryTemplates.id, status: galleryTemplates.status })
    .from(galleryTemplates)
    .where(and(eq(galleryTemplates.id, id.data), eq(galleryTemplates.teamId, auth.team.id)));
  if (!row) throw apiError(404, "not_found");
  if (row.status === "removed") return c.json({ ok: true });
  await db.batch([
    db
      .update(galleryTemplates)
      .set({ status: "removed" })
      .where(and(eq(galleryTemplates.id, row.id), eq(galleryTemplates.teamId, auth.team.id))),
    db.insert(auditLog).values(auditRow(auth, "gallery.withdrawn", row.id, now, {})),
  ]);
  return c.json({ ok: true });
});

async function findListed(db: Db, raw: string) {
  const publicId = galleryPublicIdSchema.safeParse(raw);
  if (!publicId.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(galleryTemplates)
    .where(
      and(eq(galleryTemplates.publicId, publicId.data), eq(galleryTemplates.status, "approved")),
    );
  if (!row) throw apiError(404, "not_found");
  return row;
}

function truncate(text: string, max: number) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Copies a listed template into this team. Guides become team guides when the person may write them; otherwise their
 * text goes into the step, so a lead gets the whole template without writing to the team library.
 */
gallery.post("/use/:publicId", requireCan("manage_templates"), async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const listed = await findListed(db, c.req.param("publicId"));
  const makesGuides = await canWriteGuide(auth, { projectId: null });

  const guideRows: (typeof guides.$inferInsert)[] = [];
  const steps: TemplateStep[] = listed.steps.map((step) => {
    let description = step.description ?? "";
    let guideId: string | undefined;
    if (step.guide) {
      const body = step.guide.bodyMd;
      if (makesGuides && new TextEncoder().encode(body).length <= GUIDE_BODY_MAX_BYTES) {
        guideId = ulid(now);
        guideRows.push({
          id: guideId,
          teamId: auth.team.id,
          projectId: null,
          title: truncate(step.guide.title, 200),
          bodyMd: body,
          version: 1,
          updatedBy: auth.member.id,
          updatedAt: now,
          createdAt: now,
        });
      } else {
        description = `${description}${description ? "\n\n" : ""}### ${step.guide.title}\n\n${body}`;
      }
    }
    description = truncate(description.trim(), MAX_STEP_DESCRIPTION);
    return {
      dayOffset: step.dayOffset,
      title: truncate(step.title, 200),
      ...(description ? { description } : {}),
      ...(step.checklist.length > 0 ? { checklist: step.checklist } : {}),
      ...(guideId ? { guideId } : {}),
    };
  });

  const templateId = ulid(now);
  await db.batch([
    db.insert(templates).values({
      id: templateId,
      teamId: auth.team.id,
      title: truncate(listed.title, 200),
      steps,
      createdBy: auth.member.id,
      createdAt: now,
    }),
    ...guideRows.flatMap((g) => [
      db.insert(guides).values(g),
      db.insert(guideVersions).values({
        teamId: auth.team.id,
        guideId: g.id ?? "",
        version: 1,
        bodyMd: g.bodyMd,
        updatedBy: auth.member.id,
        via: auth.via,
        at: now,
      }),
      ...replaceGuideInSearch(db, {
        id: g.id ?? "",
        teamId: auth.team.id,
        projectId: null,
        title: g.title,
        body: g.bodyMd,
      }),
    ]),
    db
      .update(galleryTemplates)
      .set({ uses: sql`${galleryTemplates.uses} + 1` })
      .where(eq(galleryTemplates.id, listed.id)),
    db.insert(auditLog).values({
      ...auditRow(auth, "gallery.used", templateId, now, { publicId: listed.publicId }),
      targetKind: "template",
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ templateId, guides: guideRows.length }, 201);
});

/** Public, rate limited with the other public routes, indexable. Only approved templates exist here. */
export async function galleryList(c: Context<AppEnv>) {
  const query = parseQuery(c, galleryListQuerySchema);
  const db = getDb(c.env);
  const rows = await db
    .select({
      publicId: galleryTemplates.publicId,
      title: galleryTemplates.title,
      category: galleryTemplates.category,
      summary: galleryTemplates.summary,
      kind: galleryTemplates.kind,
      steps: sql<number>`json_array_length(${galleryTemplates.steps})`,
      uses: galleryTemplates.uses,
    })
    .from(galleryTemplates)
    .where(
      and(
        eq(galleryTemplates.status, "approved"),
        query.category ? eq(galleryTemplates.category, query.category) : undefined,
      ),
    )
    .orderBy(desc(galleryTemplates.uses), desc(galleryTemplates.createdAt))
    .limit(100);
  c.header("cache-control", "public, max-age=60");
  return c.json<GalleryListResponse>({ templates: rows });
}

export async function galleryTemplate(c: Context<AppEnv>) {
  const row = await findListed(getDb(c.env), c.req.param("publicId") ?? "");
  c.header("cache-control", "public, max-age=60");
  return c.json<GalleryTemplateResponse>({
    template: {
      publicId: row.publicId,
      title: row.title,
      category: row.category,
      summary: row.summary,
      kind: row.kind,
      steps: row.steps,
      uses: row.uses,
    },
  });
}

/**
 * Anyone may report a listing; an operator reads the count. Gate E: one address counts once per listing per day, so a
 * single person can't run the count up. The answer is the same either way.
 */
export async function galleryReport(c: Context<AppEnv>) {
  const db = getDb(c.env);
  const now = Date.now();
  const row = await findListed(db, c.req.param("publicId") ?? "");
  const first = await takeAttempt(
    db,
    { key: `gallery_report:${row.id}:${clientIp(c)}`, limit: 1, windowMs: 24 * 60 * 60 * 1000 },
    now,
  );
  if (first) {
    await db
      .update(galleryTemplates)
      .set({ reports: sql`${galleryTemplates.reports} + 1` })
      .where(eq(galleryTemplates.id, row.id));
  }
  return c.json({ ok: true });
}
