import {
  type Capture,
  type CaptureFile,
  type CapturesResponse,
  createCaptureRequestSchema,
  type FileLinkResponse,
  idSchema,
  MAX_CAPTURE_FILES,
  MAX_CAPTURES,
  updateCaptureRequestSchema,
} from "@tishu/shared";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { captureFiles, captures, teams } from "../db/schema";
import { signFileLink } from "../files-link";
import { apiError, describeError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import type { AppEnv, AuthContext } from "../types";
import { receiveUpload } from "./files";

/**
 * Step 3.09: quick capture. Private drafts on the member's own Captured list. Every query filters by the session's
 * team and by its member, so someone else's draft, in this team or another, is a 404 like one that doesn't exist.
 * Nothing here is indexed for search or announced to the team: it's nobody else's business until it's a task.
 */
export const captureRoutes = new Hono<AppEnv>();
captureRoutes.use("*", requireCan("capture"));

const mine = (auth: AuthContext) =>
  and(eq(captures.teamId, auth.team.id), eq(captures.memberId, auth.member.id));

/** The draft, only if it's this member's own. */
export async function findOwnCapture(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(captures)
    .where(and(eq(captures.id, id.data), mine(auth)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** The draft's files, oldest first. Filtered by team and member as well, never by the draft's id alone. */
export function ownCaptureFiles(db: Db, auth: AuthContext, captureIds: string[]) {
  if (captureIds.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(captureFiles)
    .where(
      and(
        eq(captureFiles.teamId, auth.team.id),
        eq(captureFiles.memberId, auth.member.id),
        inArray(captureFiles.captureId, captureIds),
      ),
    )
    .orderBy(asc(captureFiles.createdAt));
}

const toFile = (row: typeof captureFiles.$inferSelect): CaptureFile => ({
  id: row.id,
  filename: row.filename,
  size: row.size,
  type: row.type,
  createdAt: row.createdAt,
});

function toCapture(row: typeof captures.$inferSelect, files: (typeof captureFiles.$inferSelect)[]) {
  return {
    id: row.id,
    title: row.title,
    details: row.details,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    files: files.filter((f) => f.captureId === row.id).map(toFile),
  } satisfies Capture;
}

captureRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  // MAX_CAPTURES caps how many there can be, so this is the whole list.
  const rows = await db
    .select()
    .from(captures)
    .where(mine(auth))
    .orderBy(desc(captures.createdAt))
    .limit(MAX_CAPTURES);
  const files = await ownCaptureFiles(
    db,
    auth,
    rows.map((r) => r.id),
  );
  return c.json<CapturesResponse>({ captures: rows.map((row) => toCapture(row, files)) });
});

captureRoutes.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createCaptureRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const [held] = await db.select({ n: count() }).from(captures).where(mine(auth));
  if ((held?.n ?? 0) >= MAX_CAPTURES) throw apiError(409, "too_many_captures");
  const row = {
    id: ulid(now),
    teamId: auth.team.id,
    memberId: auth.member.id,
    title: body.title,
    details: body.details || null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(captures).values(row);
  return c.json<Capture>(toCapture(row, []), 201);
});

captureRoutes.patch("/:id", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateCaptureRequestSchema);
  const db = getDb(c.env);
  const existing = await findOwnCapture(db, auth, c.req.param("id"));
  const next = {
    title: body.title ?? existing.title,
    details: body.details === undefined ? existing.details : body.details || null,
    updatedAt: Date.now(),
  };
  await db
    .update(captures)
    .set(next)
    .where(and(eq(captures.id, existing.id), mine(auth)));
  const files = await ownCaptureFiles(db, auth, [existing.id]);
  return c.json<Capture>(toCapture({ ...existing, ...next }, files));
});

captureRoutes.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const existing = await findOwnCapture(db, auth, c.req.param("id"));
  const files = await ownCaptureFiles(db, auth, [existing.id]);
  const bytes = files.reduce((sum, f) => sum + f.size, 0);
  if (files.length > 0) await c.env.FILES.delete(files.map((f) => f.r2Key));
  await db.batch([
    // The files' rows go with it (ON DELETE CASCADE).
    db.delete(captures).where(and(eq(captures.id, existing.id), mine(auth))),
    db
      .update(teams)
      .set({ storageBytes: sql`MAX(0, ${teams.storageBytes} - ${bytes})` })
      .where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ ok: true });
});

captureRoutes.post("/:id/files", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const capture = await findOwnCapture(db, auth, c.req.param("id"));
  const [held] = await db
    .select({ n: count() })
    .from(captureFiles)
    .where(
      and(
        eq(captureFiles.teamId, auth.team.id),
        eq(captureFiles.memberId, auth.member.id),
        eq(captureFiles.captureId, capture.id),
      ),
    );
  if ((held?.n ?? 0) >= MAX_CAPTURE_FILES) throw apiError(409, "too_many_capture_files");

  const file = await receiveUpload(c, db, `capture/${capture.id}`, now);
  const row = {
    ...file,
    teamId: auth.team.id,
    captureId: capture.id,
    memberId: auth.member.id,
    createdAt: now,
  };
  try {
    await db.batch([
      db.insert(captureFiles).values(row),
      // Counted against the team's storage now, like any upload; nothing changes when it moves to a task.
      db
        .update(teams)
        .set({ storageBytes: sql`${teams.storageBytes} + ${file.size}` })
        .where(eq(teams.id, auth.team.id)),
    ]);
  } catch (error) {
    // The draft may have been deleted or made into a task meanwhile. Either way nothing points at the object.
    log.error("Couldn't save a captured file", { cause: describeError(error as Error) });
    await c.env.FILES.delete(file.r2Key);
    throw error;
  }
  return c.json<CaptureFile>(toFile(row), 201);
});

captureRoutes.get("/:id/files/:fileId", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const capture = await findOwnCapture(db, auth, c.req.param("id"));
  const fileId = idSchema.safeParse(c.req.param("fileId"));
  if (!fileId.success) throw apiError(404, "not_found");
  const files = await ownCaptureFiles(db, auth, [capture.id]);
  const file = files.find((f) => f.id === fileId.data);
  if (!file) throw apiError(404, "not_found");
  const link = await signFileLink(c.env, file.id, Date.now());
  if (!link) throw apiError(503, "files_not_set_up");
  return c.json<FileLinkResponse>(link);
});
