import {
  type Attachment,
  baseFileType,
  can,
  contentMatchesType,
  type FileLinkResponse,
  idSchema,
  isAllowedFileType,
  MAX_FILE_BYTES,
  safeFilename,
  SNIFF_BYTES,
} from "@tishu/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { ulid } from "ulid";
import { actorFor } from "../auth/permissions";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { signFileLink } from "../files-link";
import { type Db, getDb } from "../db/client";
import { attachments, tasks, teams } from "../db/schema";
import { apiError, describeError } from "../lib/http";
import { addToSearch, removeFromSearch } from "../search";
import { checkStorageFree } from "../lib/plans";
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
    .select({
      attachment: attachments,
      task: {
        projectId: tasks.projectId,
        createdBy: tasks.createdBy,
        assigneeId: tasks.assigneeId,
      },
    })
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
  if (!row || !(await auth.allowedProjectIds()).includes(row.task.projectId)) {
    throw apiError(404, "not_found");
  }
  return row;
}

function readFilename(header: string | undefined) {
  try {
    return safeFilename(decodeURIComponent(header ?? ""));
  } catch {
    throw apiError(400, "bad_request");
  }
}

/**
 * Reads the start of the upload so its content can be checked, then hands back a stream of the whole file again,
 * of exactly the declared length, for R2.
 */
async function peek(body: ReadableStream<Uint8Array>, length: number) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let read = 0;
  let done = false;
  while (read < SNIFF_BYTES && !done) {
    const next = await reader.read();
    if (next.done) done = true;
    else {
      chunks.push(next.value);
      read += next.value.length;
    }
  }
  const head = new Uint8Array(read);
  let at = 0;
  for (const chunk of chunks) {
    head.set(chunk, at);
    at += chunk.length;
  }
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.length > 0) controller.enqueue(head);
      if (done) controller.close();
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  // A body longer or shorter than it said makes the stream fail, and so the R2 write.
  const fixed = new FixedLengthStream(length);
  void rest.pipeTo(fixed.writable).catch(() => undefined);
  return {
    sample: head.subarray(0, SNIFF_BYTES),
    complete: done && read <= SNIFF_BYTES,
    stream: fixed.readable,
  };
}

/** Mounted at `/api/tasks`. The request body is the file itself, so it streams into R2 without being held in memory. */
export const taskFiles = new Hono<AppEnv>();

/**
 * Takes one uploaded file into R2 under `team/<team>/<prefix>/<id>`: the type, size and per-person limits, then the
 * content check. The caller records it, and deletes the object again if that fails.
 */
export async function receiveUpload(
  c: Context<AppEnv>,
  db: Db,
  prefix: string,
  now: number,
): Promise<{ id: string; r2Key: string; filename: string; size: number; type: string }> {
  const auth = c.var.auth;
  const type = baseFileType(c.req.header("content-type"));
  if (!isAllowedFileType(type)) throw apiError(415, "file_type");

  // R2 needs to know the size up front, and this stops an oversized upload before any of it is read.
  const length = Number(c.req.header("content-length"));
  if (!Number.isInteger(length) || length <= 0 || !c.req.raw.body) {
    throw apiError(400, "file_size_unknown");
  }
  if (length > MAX_FILE_BYTES) throw apiError(413, "too_large");
  // Step 5.04: the plan's storage. Checked before anything is read, so a full team spends nothing on the upload.
  await checkStorageFree(c.env, db, auth.team, length, now);

  if (!(await takeAttempt(db, uploadRule(auth.member.id), now))) {
    throw apiError(429, "too_many_uploads");
  }

  const filename = readFilename(c.req.header("x-filename"));

  // The declared type is only believed when the file's first bytes agree, so HTML or a program can't pass as a PDF.
  const { sample, complete, stream } = await peek(c.req.raw.body, length);
  if (!contentMatchesType(type, sample, complete)) {
    await stream.cancel().catch(() => undefined);
    throw apiError(415, "file_type");
  }

  const id = ulid(now);
  const r2Key = `team/${auth.team.id}/${prefix}/${id}`;
  const stored = await c.env.FILES.put(r2Key, stream, {
    httpMetadata: { contentType: type },
  });
  return { id, r2Key, filename, size: stored.size, type };
}

taskFiles.post("/:id/files", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();

  const task = await findVisibleTask(db, auth, c.req.param("id"));
  const { id, r2Key, filename, size, type } = await receiveUpload(c, db, `task/${task.id}`, now);

  try {
    await db.batch([
      db.insert(attachments).values({
        id,
        teamId: auth.team.id,
        taskId: task.id,
        r2Key,
        filename,
        size,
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
      db
        .update(teams)
        .set({ changedAt: now, storageBytes: sql`${teams.storageBytes} + ${size}` })
        .where(eq(teams.id, auth.team.id)),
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
    size,
    type,
    uploadedBy: auth.member.id,
    uploadedByName: auth.member.name,
    createdAt: now,
    submissionId: null,
  };
  return c.json(body, 201);
});

/**
 * Mounted at `/api/files`. The app's origin never serves a file's bytes: after the access check it hands out a
 * short-lived signed link to the files hostname (step 2.06).
 */
export const files = new Hono<AppEnv>();

files.get("/:id", async (c) => {
  const db = getDb(c.env);
  const { attachment } = await findVisibleAttachment(db, c.var.auth, c.req.param("id"));
  const link = await signFileLink(c.env, attachment.id, Date.now());
  if (!link) throw apiError(503, "files_not_set_up");
  return c.json<FileLinkResponse>(link);
});

files.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const { attachment, task } = await findVisibleAttachment(db, auth, c.req.param("id"));
  // The uploader, or anyone who may edit the task. Once handed in for review, a file is part of the record, so only
  // someone who may edit the task can take it away.
  const mayDelete =
    (attachment.uploadedBy === auth.member.id && attachment.submissionId === null) ||
    can(await actorFor(auth), "edit_task", { ...task, part: "details" });
  if (!mayDelete) throw apiError(403, "forbidden");

  await c.env.FILES.delete(attachment.r2Key);
  await db.batch([
    db
      .delete(attachments)
      .where(and(eq(attachments.id, attachment.id), eq(attachments.teamId, auth.team.id))),
    removeFromSearch(db, attachment.id),
    db
      .update(teams)
      .set({
        changedAt: now,
        storageBytes: sql`MAX(0, ${teams.storageBytes} - ${attachment.size})`,
      })
      .where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ ok: true });
});
