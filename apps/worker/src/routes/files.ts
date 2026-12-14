import {
  isManager,
  type Attachment,
  baseFileType,
  idSchema,
  IMAGE_TYPES,
  isAllowedFileType,
  MAX_FILE_BYTES,
  safeFilename,
} from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import { attachments, tasks, teams } from "../db/schema";
import { apiError, describeError } from "../lib/http";
import { addToSearch, removeFromSearch } from "../search";
import type { AppEnv, AuthContext } from "../types";
import { log } from "../lib/log";

// Tech-plan §12: search and upload are rate-limited per person.
const uploadRule = (memberId: string): ThrottleRule => ({
  key: `upload:member:${memberId}`,
  limit: 30,
  windowMs: 60 * 60 * 1000,
});

/** The task, only if this member may see it. The same 404 for "doesn't exist" and "not yours". */
async function findVisibleTask(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [task] = await db
    .select({ id: tasks.id, projectId: tasks.projectId })
    .from(tasks)
    .where(and(eq(tasks.id, id.data), eq(tasks.teamId, auth.team.id), isNull(tasks.archivedAt)));
  if (!task || !(await auth.allowedProjectIds()).includes(task.projectId)) {
    throw apiError(404, "not_found");
  }
  return task;
}

async function findVisibleAttachment(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select({ attachment: attachments, projectId: tasks.projectId })
    .from(attachments)
    .innerJoin(tasks, eq(tasks.id, attachments.taskId))
    .where(
      and(
        eq(attachments.id, id.data),
        eq(attachments.teamId, auth.team.id),
        eq(tasks.teamId, auth.team.id),
        isNull(tasks.archivedAt),
      ),
    );
  if (!row || !(await auth.allowedProjectIds()).includes(row.projectId)) {
    throw apiError(404, "not_found");
  }
  return row.attachment;
}

function readFilename(header: string | undefined) {
  try {
    return safeFilename(decodeURIComponent(header ?? ""));
  } catch {
    throw apiError(400, "bad_request");
  }
}

/** `Content-Disposition`, encoded so a filename can't add a header or break out of the quotes (RFC 6266). */
function disposition(kind: "inline" | "attachment", filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Mounted at `/api/tasks`. The request body is the file itself, so it streams into R2 without being held in memory. */
export const taskFiles = new Hono<AppEnv>();

taskFiles.post("/:id/files", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();

  const task = await findVisibleTask(db, auth, c.req.param("id"));

  const type = baseFileType(c.req.header("content-type"));
  if (!isAllowedFileType(type)) throw apiError(415, "file_type");

  // R2 needs to know the size up front, and this stops an oversized upload before any of it is read.
  const length = Number(c.req.header("content-length"));
  if (!Number.isInteger(length) || length <= 0 || !c.req.raw.body) {
    throw apiError(400, "file_size_unknown");
  }
  if (length > MAX_FILE_BYTES) throw apiError(413, "too_large");

  if (!(await takeAttempt(db, uploadRule(auth.member.id), now))) {
    throw apiError(429, "too_many_uploads");
  }

  const filename = readFilename(c.req.header("x-filename"));

  const id = ulid(now);
  const r2Key = `team/${auth.team.id}/task/${task.id}/${id}`;
  const stored = await c.env.FILES.put(r2Key, c.req.raw.body, {
    httpMetadata: { contentType: type },
  });

  try {
    await db.batch([
      db.insert(attachments).values({
        id,
        teamId: auth.team.id,
        taskId: task.id,
        r2Key,
        filename,
        size: stored.size,
        type,
        uploadedBy: auth.member.id,
        createdAt: now,
      }),
      addToSearch(db, {
        kind: "file",
        refId: id,
        teamId: auth.team.id,
        projectId: task.projectId,
        text: filename,
      }),
      db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
    ]);
  } catch (error) {
    // Otherwise the file would sit in R2 with nothing pointing at it, forever.
    log.error("Couldn't save an attachment", { cause: describeError(error as Error) });
    await c.env.FILES.delete(r2Key);
    throw error;
  }

  const body: Attachment = {
    id,
    filename,
    size: stored.size,
    type,
    uploadedBy: auth.member.id,
    uploadedByName: auth.member.name,
    createdAt: now,
  };
  return c.json(body, 201);
});

/** Mounted at `/api/files`. There are no public links: every download comes through this access check. */
export const files = new Hono<AppEnv>();

files.get("/:id", async (c) => {
  const db = getDb(c.env);
  const attachment = await findVisibleAttachment(db, c.var.auth, c.req.param("id"));
  const object = await c.env.FILES.get(attachment.r2Key);
  if (!object) throw apiError(404, "not_found");

  const isImage = IMAGE_TYPES.includes(attachment.type);
  return new Response(object.body, {
    headers: {
      "content-type": attachment.type,
      "content-length": String(object.size),
      // Only images show in the page. Everything else downloads, so a file can't run as if it were part of TishU.
      "content-disposition": disposition(isImage ? "inline" : "attachment", attachment.filename),
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
});

files.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const attachment = await findVisibleAttachment(db, auth, c.req.param("id"));
  if (!isManager(auth.member.role) && attachment.uploadedBy !== auth.member.id) {
    throw apiError(403, "forbidden");
  }

  await c.env.FILES.delete(attachment.r2Key);
  await db.batch([
    db
      .delete(attachments)
      .where(and(eq(attachments.id, attachment.id), eq(attachments.teamId, auth.team.id))),
    removeFromSearch(db, attachment.id),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ ok: true });
});
