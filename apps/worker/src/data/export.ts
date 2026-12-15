import { EXPORT_KEEP_MS, type DataExport, type DataExportKind } from "@tishu/shared";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import {
  attachments,
  captureFiles,
  dataExportEntries,
  dataExportParts,
  dataExports,
  members,
} from "../db/schema";
import { log } from "../lib/log";
import { crc32 } from "./crc32";
import { exportColumns, tableName, TEAM_TABLES, type TeamTable } from "./tables";
import {
  centralDirectory,
  dataDescriptor,
  dosTime,
  localHeader,
  MAX_ENTRY_BYTES,
  safeZipName,
  type ZipEntry,
} from "./zip";

/**
 * Step 5.06: building an export, a few megabytes at a time. The zip is written front to back into one R2 multipart
 * upload. Each piece carries on from `state`: it adds rows and file bytes until it has read its budget, uploads every
 * full 5 MiB part, and keeps the rest (the "carry", under 5 MiB) in R2 for the next piece. A piece runs from the cron
 * and, much faster, while the person who asked keeps the page open. Only one piece runs at a time (`lease_until`), and
 * a piece that dies part-way is simply run again from the state it started from.
 */

type Env = { DB: D1Database; FILES: R2Bucket };

/** R2 needs every part but the last to be the same size, at least 5 MiB. */
export const PART_BYTES = 5 * 1024 * 1024;
/** Bytes a piece reads by default (rows turned into JSON, plus file bytes): a few ms of CPU at most. */
export const PIECE_BUDGET = 2 * 1024 * 1024;
/** Database queries and R2 reads in one piece, well under the per-request limit on subrequests. */
const PIECE_OPS = 25;
const PAGE_ROWS = 200;
const LEASE_MS = 2 * 60 * 1000;
/** An export still building after this long has stalled; the cron gives up on it. */
export const STALE_EXPORT_MS = 3 * 24 * 60 * 60 * 1000;

type Current = { path: string; offset: number; crc: number; size: number; rows: number };

export type ExportState = {
  phase: "readme" | "tables" | "files" | "finish" | "done";
  /** The next entry's number, and how many zip bytes have been produced so far. */
  seq: number;
  written: number;
  /** The next part to upload, and the bytes in the carry object. */
  part: number;
  carry: number;
  table: number;
  lastRowid: number;
  current: Current | null;
  /** Files go in id order; the last one finished, and how far into the current one. */
  fileAfter: string;
  fileId: string | null;
  fileKey: string | null;
  fileOffset: number;
  fileEtag: string | null;
  filesBytes: number;
  filesDone: number;
  /** One time for every entry, so the zip is the same however many pieces it took. */
  madeAt: number;
};

export const zipKey = (teamId: string, exportId: string) => `exports/${teamId}/${exportId}.zip`;
const carryKey = (teamId: string, exportId: string) => `exports/${teamId}/${exportId}.carry`;

type Row = typeof dataExports.$inferSelect;

export function exportView(row: Row): DataExport {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    progress: row.status === "ready" ? 100 : Math.min(99, Math.max(0, row.progress)),
    bytes: row.status === "ready" ? row.bytes : null,
    createdAt: row.createdAt,
    readyAt: row.readyAt,
    expiresAt: row.status === "ready" ? row.expiresAt : null,
  };
}

/** The files an export takes: every task file for a team; for a person, what they uploaded and their own drafts. */
function fileQuery(env: Env, row: Row, after: string) {
  const db = getDb(env);
  const tasksFiles = db
    .select({
      id: attachments.id,
      r2Key: attachments.r2Key,
      filename: attachments.filename,
      size: attachments.size,
      folder: sql<string>`'task-' || ${attachments.taskId}`.as("folder"),
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.teamId, row.teamId),
        row.kind === "personal" ? eq(attachments.uploadedBy, row.memberId) : undefined,
        sql`${attachments.id} > ${after}`,
      ),
    );
  if (row.kind === "team") return tasksFiles.orderBy(asc(attachments.id)).limit(1);
  const drafts = db
    .select({
      id: captureFiles.id,
      r2Key: captureFiles.r2Key,
      filename: captureFiles.filename,
      size: captureFiles.size,
      folder: sql<string>`'draft-' || ${captureFiles.captureId}`.as("folder"),
    })
    .from(captureFiles)
    .where(
      and(
        eq(captureFiles.teamId, row.teamId),
        eq(captureFiles.memberId, row.memberId),
        sql`${captureFiles.id} > ${after}`,
      ),
    );
  return tasksFiles
    .union(drafts)
    .orderBy(sql`id`)
    .limit(1);
}

async function fileBytesTotal(env: Env, teamId: string, kind: DataExportKind, memberId: string) {
  const db = getDb(env);
  const [tasksFiles] = await db
    .select({ n: sql<number>`COALESCE(SUM(${attachments.size}), 0)` })
    .from(attachments)
    .where(
      and(
        eq(attachments.teamId, teamId),
        kind === "personal" ? eq(attachments.uploadedBy, memberId) : undefined,
      ),
    );
  if (kind === "team") return Number(tasksFiles?.n ?? 0);
  const [drafts] = await db
    .select({ n: sql<number>`COALESCE(SUM(${captureFiles.size}), 0)` })
    .from(captureFiles)
    .where(and(eq(captureFiles.teamId, teamId), eq(captureFiles.memberId, memberId)));
  return Number(tasksFiles?.n ?? 0) + Number(drafts?.n ?? 0);
}

export async function createExport(
  env: Env,
  teamId: string,
  memberId: string,
  kind: DataExportKind,
  now: number,
) {
  const state: ExportState = {
    phase: "readme",
    seq: 0,
    written: 0,
    part: 1,
    carry: 0,
    table: 0,
    lastRowid: 0,
    current: null,
    fileAfter: "",
    fileId: null,
    fileKey: null,
    fileOffset: 0,
    fileEtag: null,
    filesBytes: await fileBytesTotal(env, teamId, kind, memberId),
    filesDone: 0,
    madeAt: now,
  };
  const id = ulid(now);
  const [row] = await getDb(env)
    .insert(dataExports)
    .values({ id, teamId, memberId, kind, status: "building", state, createdAt: now })
    .returning();
  if (!row) throw new Error("Export not saved");
  return row;
}

/** The tables in one kind of export, in the order they go into the zip. */
function exportTables(kind: DataExportKind): { name: string; def: TeamTable | null }[] {
  const tables: { name: string; def: TeamTable | null }[] = TEAM_TABLES.map((def) => ({
    name: tableName(def.table),
    def,
  }));
  // The team's own row first; for a person, their account and its ways in too.
  const extra = kind === "team" ? ["teams"] : ["teams", "users", "sign_in_methods"];
  return [...extra.map((name) => ({ name, def: null })), ...tables];
}

/** Columns for the tables outside TEAM_TABLES: the team row and, in a personal export, the account. */
const OWN_COLUMNS: Record<string, { columns: string[]; where: string }> = {
  teams: {
    columns: [
      "id",
      "name",
      "slug",
      "task_prefix",
      "timezone",
      "settings",
      "working_days",
      "sign_in_methods",
      "plan",
      "plan_until",
      "billing_status",
      "created_at",
    ],
    where: "id = ?1",
  },
  users: { columns: ["id", "email", "name", "avatar_url", "created_at"], where: "id = ?3" },
  sign_in_methods: {
    columns: ["id", "provider", "email", "created_at", "last_used_at"],
    where: "user_id = ?3",
  },
};
const OWN_JSON = new Set(["settings", "working_days", "sign_in_methods"]);

/** One page of a table's rows for this export: the SQL and its values. ?1 team, ?2 member, ?3 account. */
function pageQuery(name: string, def: TeamTable | null, row: Row) {
  if (!def) {
    const own = OWN_COLUMNS[name];
    if (!own) throw new Error(`No columns for ${name}`);
    return {
      columns: own.columns.map((column) => ({
        name: column,
        kind: OWN_JSON.has(column) && name === "teams" ? ("json" as const) : ("plain" as const),
      })),
      where: own.where,
    };
  }
  const columns = exportColumns(def).map((column) => ({
    name: column.name,
    kind: column.kind === "json" || column.kind === "boolean" ? column.kind : ("plain" as const),
  }));
  let where = "team_id = ?1";
  if (row.kind === "team") {
    if (def.team === "none") where = "0";
    else if (def.team && def.team !== "all") where += ` AND (${def.team})`;
  } else {
    where =
      def.personal.length === 0
        ? "0"
        : `${where} AND (${def.personal.map((column) => `"${column}" = ?2`).join(" OR ")})`;
  }
  return { columns, where };
}

function decode(value: unknown, kind: "plain" | "json" | "boolean") {
  if (value === null || value === undefined) return null;
  if (kind === "boolean") return value === 1 || value === true;
  if (kind === "json" && typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

const encoder = new TextEncoder();

/** The bytes a piece produces, and the entries it finishes. */
class Output {
  private chunks: Uint8Array[] = [];
  length = 0;
  push(bytes: Uint8Array) {
    if (bytes.length === 0) return;
    this.chunks.push(bytes);
    this.length += bytes.length;
  }
  /** Takes the first `n` bytes off the front. */
  take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const chunk = this.chunks[0];
      if (!chunk) break;
      const want = n - at;
      if (chunk.length <= want) {
        out.set(chunk, at);
        at += chunk.length;
        this.chunks.shift();
      } else {
        out.set(chunk.subarray(0, want), at);
        this.chunks[0] = chunk.subarray(want);
        at += want;
      }
    }
    this.length -= n;
    return out;
  }
}

export class ExportFailed extends Error {}

type PieceResult = "busy" | "more" | "ready" | "failed";

/**
 * Runs one piece of an export. Returns "busy" when another piece holds it, "more" when there's more to do, "ready"
 * when the zip is finished, "failed" when it can't be finished (a file changed part-way, say).
 */
export async function runExportPiece(
  env: Env,
  exportId: string,
  now: number,
  budget = PIECE_BUDGET,
): Promise<PieceResult> {
  const db = getDb(env);
  const [row] = await db
    .update(dataExports)
    .set({ leaseUntil: now + LEASE_MS })
    .where(
      and(
        eq(dataExports.id, exportId),
        eq(dataExports.status, "building"),
        or(isNull(dataExports.leaseUntil), lt(dataExports.leaseUntil, now)),
      ),
    )
    .returning();
  if (!row) return "busy";
  try {
    return await piece(env, row, now, budget);
  } catch (error) {
    if (!(error instanceof ExportFailed)) throw error;
    log.warn("Export failed", { exportId, reason: error.message });
    await failExport(env, row, error.message);
    return "failed";
  }
}

async function piece(env: Env, row: Row, now: number, budget: number): Promise<PieceResult> {
  const db = getDb(env);
  const state = structuredClone(row.state) as ExportState;
  const when = dosTime(state.madeAt);
  const out = new Output();
  const finished: ZipEntry[] = [];
  let left = budget;
  let ops = 0;

  if (state.carry > 0) {
    const carry = await env.FILES.get(carryKey(row.teamId, row.id));
    if (!carry) throw new ExportFailed("carry missing");
    const bytes = new Uint8Array(await carry.arrayBuffer());
    if (bytes.length !== state.carry) throw new ExportFailed("carry changed");
    out.push(bytes);
  }

  const write = (bytes: Uint8Array) => {
    out.push(bytes);
    state.written += bytes.length;
  };
  const begin = (path: string) => {
    const offset = state.written;
    write(localHeader(path, when));
    state.current = { path, offset, crc: 0, size: 0, rows: 0 };
  };
  const body = (bytes: Uint8Array) => {
    const current = state.current;
    if (!current) throw new Error("No entry open");
    current.crc = crc32(bytes, current.crc);
    current.size += bytes.length;
    if (current.size > MAX_ENTRY_BYTES) throw new ExportFailed("entry too large");
    write(bytes);
  };
  const end = () => {
    const current = state.current;
    if (!current) throw new Error("No entry open");
    write(dataDescriptor(current.crc, current.size));
    finished.push({
      path: current.path,
      offset: current.offset,
      crc: current.crc,
      size: current.size,
    });
    state.seq += 1;
    state.current = null;
  };

  const tables = exportTables(row.kind);
  let accountId: string | null = null;
  if (row.kind === "personal") {
    const [member] = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.id, row.memberId), eq(members.teamId, row.teamId)));
    accountId = member?.userId ?? null;
    ops += 1;
  }

  while (left > 0 && ops < PIECE_OPS && state.phase !== "done") {
    if (state.phase === "readme") {
      begin("README.txt");
      body(encoder.encode(readme(row.kind, state.madeAt)));
      end();
      state.phase = "tables";
      continue;
    }

    if (state.phase === "tables") {
      const entry = tables[state.table];
      if (!entry) {
        state.phase = "files";
        continue;
      }
      if (!state.current) {
        begin(`data/${entry.name}.json`);
        body(encoder.encode("["));
      }
      const { columns, where } = pageQuery(entry.name, entry.def, row);
      const list = columns.map((column) => `"${column.name}"`).join(", ");
      const result = await env.DB.prepare(
        `SELECT rowid AS "__rowid", ${list} FROM "${entry.name}" WHERE (${where}) AND rowid > ?4 ORDER BY rowid LIMIT ${PAGE_ROWS}`,
      )
        .bind(row.teamId, row.memberId, accountId ?? "", state.lastRowid)
        .all<Record<string, unknown>>();
      ops += 1;
      const current = state.current;
      if (!current) throw new Error("No entry open");
      for (const record of result.results) {
        const value: Record<string, unknown> = {};
        for (const column of columns) value[column.name] = decode(record[column.name], column.kind);
        const text = `${current.rows === 0 ? "\n" : ",\n"}${JSON.stringify(value)}`;
        const bytes = encoder.encode(text);
        body(bytes);
        left -= bytes.length;
        current.rows += 1;
        state.lastRowid = Number(record.__rowid);
      }
      if (result.results.length < PAGE_ROWS) {
        body(encoder.encode(current.rows === 0 ? "]\n" : "\n]\n"));
        end();
        state.table += 1;
        state.lastRowid = 0;
      }
      continue;
    }

    if (state.phase === "files") {
      if (!state.fileId) {
        const [next] = await fileQuery(env, row, state.fileAfter);
        ops += 1;
        if (!next) {
          state.phase = "finish";
          continue;
        }
        // A file deleted since it was listed is left out; one that changes while it's being read stops the export.
        const head = await env.FILES.head(next.r2Key);
        ops += 1;
        if (!head) {
          state.fileAfter = next.id;
          state.filesDone += next.size;
          continue;
        }
        begin(`files/${next.folder}/${next.id}-${safeZipName(next.filename)}`);
        state.fileId = next.id;
        state.fileKey = next.r2Key;
        state.fileOffset = 0;
        state.fileEtag = head.etag;
        if (head.size === 0) {
          end();
          state.fileAfter = next.id;
          state.fileId = null;
          state.fileKey = null;
        }
        continue;
      }
      if (!state.fileKey) throw new Error("No file open");
      const length = Math.max(1, Math.min(left, 1024 * 1024));
      const object = await env.FILES.get(state.fileKey, {
        range: { offset: state.fileOffset, length },
        onlyIf: { etagMatches: state.fileEtag ?? "" },
      });
      ops += 1;
      if (!object || !("body" in object)) throw new ExportFailed("file changed while being read");
      const bytes = new Uint8Array(await object.arrayBuffer());
      body(bytes);
      left -= bytes.length;
      state.fileOffset += bytes.length;
      state.filesDone += bytes.length;
      if (bytes.length === 0 || state.fileOffset >= object.size) {
        if (state.fileOffset !== object.size) throw new ExportFailed("file size changed");
        end();
        state.fileAfter = state.fileId;
        state.fileId = null;
        state.fileKey = null;
        state.fileOffset = 0;
        state.fileEtag = null;
      }
      continue;
    }

    if (state.phase === "finish") {
      const earlier = await db
        .select({
          path: dataExportEntries.path,
          offset: dataExportEntries.offset,
          crc: dataExportEntries.crc,
          size: dataExportEntries.size,
        })
        .from(dataExportEntries)
        .where(eq(dataExportEntries.exportId, row.id))
        .orderBy(asc(dataExportEntries.seq));
      ops += 1;
      const directory = centralDirectory([...earlier, ...finished], state.written, when);
      write(directory);
      state.phase = "done";
    }
  }

  // Upload every full part; keep the rest for the next piece, or send it as the last part.
  const upload = row.uploadId
    ? env.FILES.resumeMultipartUpload(zipKey(row.teamId, row.id), row.uploadId)
    : await env.FILES.createMultipartUpload(zipKey(row.teamId, row.id), {
        httpMetadata: { contentType: "application/zip" },
      });
  const parts: { partNumber: number; etag: string }[] = [];
  while (out.length >= PART_BYTES && !(state.phase === "done" && out.length === PART_BYTES)) {
    parts.push(await upload.uploadPart(state.part, out.take(PART_BYTES)));
    state.part += 1;
  }
  const done = state.phase === "done";
  if (done) {
    parts.push(await upload.uploadPart(state.part, out.take(out.length)));
    state.part += 1;
    state.carry = 0;
  } else {
    state.carry = out.length;
    if (state.carry > 0) await env.FILES.put(carryKey(row.teamId, row.id), out.take(out.length));
  }

  const firstSeq = state.seq - finished.length;
  const saves = [
    ...finished.map((entry, i) =>
      db
        .insert(dataExportEntries)
        .values({ exportId: row.id, seq: firstSeq + i, ...entry })
        .onConflictDoUpdate({
          target: [dataExportEntries.exportId, dataExportEntries.seq],
          set: { path: entry.path, offset: entry.offset, crc: entry.crc, size: entry.size },
        }),
    ),
    ...parts.map((part) =>
      db
        .insert(dataExportParts)
        .values({ exportId: row.id, partNumber: part.partNumber, etag: part.etag })
        .onConflictDoUpdate({
          target: [dataExportParts.exportId, dataExportParts.partNumber],
          set: { etag: part.etag },
        }),
    ),
  ];

  if (!done) {
    await db.batch([
      db
        .update(dataExports)
        .set({
          state,
          uploadId: upload.uploadId,
          progress: progressOf(state, tables.length),
          leaseUntil: null,
        })
        .where(eq(dataExports.id, row.id)),
      ...saves,
    ]);
    return "more";
  }

  if (saves.length > 0) await db.batch(saves as [(typeof saves)[number], ...typeof saves]);
  const all = await db
    .select({ partNumber: dataExportParts.partNumber, etag: dataExportParts.etag })
    .from(dataExportParts)
    .where(and(eq(dataExportParts.exportId, row.id), lt(dataExportParts.partNumber, state.part)))
    .orderBy(asc(dataExportParts.partNumber));
  await upload.complete(all);
  if (row.state.carry) await env.FILES.delete(carryKey(row.teamId, row.id));
  await db.batch([
    db
      .update(dataExports)
      .set({
        state,
        uploadId: null,
        status: "ready",
        progress: 100,
        bytes: state.written,
        readyAt: now,
        expiresAt: now + EXPORT_KEEP_MS,
        leaseUntil: null,
      })
      .where(eq(dataExports.id, row.id)),
    db.delete(dataExportEntries).where(eq(dataExportEntries.exportId, row.id)),
    db.delete(dataExportParts).where(eq(dataExportParts.exportId, row.id)),
  ]);
  return "ready";
}

function progressOf(state: ExportState, tables: number) {
  const tableShare = state.filesBytes > 0 ? 10 : 98;
  if (state.phase === "readme") return 0;
  if (state.phase === "tables") return Math.floor((tableShare * state.table) / Math.max(1, tables));
  if (state.phase === "files") {
    return tableShare + Math.floor((88 * state.filesDone) / Math.max(1, state.filesBytes));
  }
  return 99;
}

/** Ends an export that can't be finished, and removes what it had written. */
export async function failExport(env: Env, row: Row, reason: string) {
  await dropExportFiles(env, row);
  await getDb(env)
    .update(dataExports)
    .set({ status: "failed", error: reason.slice(0, 200), leaseUntil: null, uploadId: null })
    .where(eq(dataExports.id, row.id));
}

/** Removes an export's zip, its carry and any unfinished upload. Safe to call more than once. */
export async function dropExportFiles(
  env: Env,
  row: { id: string; teamId: string; uploadId: string | null },
) {
  if (row.uploadId) {
    await env.FILES.resumeMultipartUpload(zipKey(row.teamId, row.id), row.uploadId)
      .abort()
      .catch(() => undefined);
  }
  await env.FILES.delete([zipKey(row.teamId, row.id), carryKey(row.teamId, row.id)]);
}

/**
 * The cron's part: delete exports past their keep date, give up on stalled ones, and move the oldest building
 * export on by one small piece.
 */
export async function runExportJobs(env: Env, now: number, budget: number) {
  const db = getDb(env);
  const old = await db
    .select()
    .from(dataExports)
    .where(
      or(
        and(eq(dataExports.status, "ready"), lt(dataExports.expiresAt, now)),
        and(eq(dataExports.status, "building"), lt(dataExports.createdAt, now - STALE_EXPORT_MS)),
      ),
    )
    .limit(10);
  for (const row of old) {
    await dropExportFiles(env, row);
    await db
      .update(dataExports)
      .set({
        status: row.status === "ready" ? "expired" : "failed",
        error: row.status === "ready" ? null : "stalled",
        uploadId: null,
        leaseUntil: null,
      })
      .where(eq(dataExports.id, row.id));
  }
  const [next] = await db
    .select({ id: dataExports.id })
    .from(dataExports)
    .where(
      and(
        eq(dataExports.status, "building"),
        or(isNull(dataExports.leaseUntil), lt(dataExports.leaseUntil, now)),
      ),
    )
    .orderBy(asc(dataExports.createdAt))
    .limit(1);
  if (next) await runExportPiece(env, next.id, now, budget);
}

/** Exports of a team that are still being built, to stop when the team is deleted. */
export async function buildingExports(env: Env, teamId: string) {
  return getDb(env)
    .select()
    .from(dataExports)
    .where(and(eq(dataExports.teamId, teamId), inArray(dataExports.status, ["building", "ready"])));
}

function readme(kind: DataExportKind, madeAt: number) {
  const made = new Date(madeAt).toISOString();
  const who =
    kind === "team"
      ? "everything your team keeps in TishU"
      : "what you wrote in this team and what TishU records about you";
  return [
    `TishU export: ${who}.`,
    `Started ${made} (UTC). It was built over a few minutes, so changes made meanwhile may or may not be in it.`,
    "",
    "data/<table>.json  One file for each table, as a list of rows. Column names are as stored.",
    "                   Times are milliseconds since 1970-01-01 UTC. Ids link rows across files.",
    "files/             The files themselves, in a folder for each task (task-<task id>)" +
      (kind === "personal" ? " or private draft (draft-<draft id>)." : "."),
    "",
    kind === "team"
      ? "Private drafts, personal inboxes and people's own prompt answers are left out: each person can download their own."
      : "Rows about other people are included only where they are part of something you wrote or were given.",
    "Secrets such as sign-in token hashes and push addresses are never exported.",
    "",
  ].join("\n");
}
