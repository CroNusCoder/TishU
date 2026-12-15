import { env } from "cloudflare:workers";
import {
  dataExportListSchema,
  dataExportSchema,
  EXPORT_KEEP_MS,
  exportLinkResponseSchema,
  FORMER_MEMBER_NAME,
  meResponseSchema,
  TEAM_DELETION_GRACE_MS,
  teamDeletionResponseSchema,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import {
  createExport,
  PART_BYTES,
  runExportJobs,
  runExportPiece,
  zipKey,
} from "../src/data/export";
import { deletionOrder, schemaTeamTables, tableName, TEAM_TABLES } from "../src/data/tables";
import {
  attachments,
  captureFiles,
  captures,
  dataExports,
  members,
  notifications,
  sessions,
  tasks,
  teams,
  users,
} from "../src/db/schema";
import { signFileLink } from "../src/files-link";
import { knownErrorCodes } from "../src/lib/errors";
import { DATA_CONTROL_ERRORS } from "@tishu/shared";
import { as, db, errorBody, fetchWorker, makeTeam, userFor } from "./helpers";
import { entryJson, readZip } from "./zip-reader";

// Step 5.06: exports, deleting a team, erasing a former member.

type Team = Awaited<ReturnType<typeof makeTeam>>;

const ulidLike = () => {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  return Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => alphabet[b % 32]).join("");
};

async function addTask(team: Team, title = "A task", assigneeId: string | null = null) {
  const id = ulidLike();
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId: team.projectA,
      title,
      createdBy: team.adminId,
      assigneeId,
      number: Math.floor(Math.random() * 100000),
      createdAt: now,
      updatedAt: now,
    } as typeof tasks.$inferInsert);
  return id;
}

async function addFile(
  team: Team,
  taskId: string,
  bytes: Uint8Array,
  by: string,
  name = "notes.txt",
) {
  const id = ulidLike();
  const r2Key = `team/${team.teamId}/task/${taskId}/${id}`;
  await env.FILES.put(r2Key, bytes);
  await db().insert(attachments).values({
    id,
    teamId: team.teamId,
    taskId,
    r2Key,
    filename: name,
    size: bytes.length,
    type: "text/plain",
    uploadedBy: by,
    createdAt: Date.now(),
  });
  return { id, r2Key };
}

async function buildAll(exportId: string, budget = 256 * 1024) {
  for (let i = 0; i < 500; i += 1) {
    const result = await runExportPiece(env, exportId, Date.now(), budget);
    if (result === "ready" || result === "failed") return result;
    if (result === "busy") throw new Error("Lease held");
  }
  throw new Error("Export never finished");
}

async function zipOf(teamId: string, exportId: string) {
  const object = await env.FILES.get(zipKey(teamId, exportId));
  if (!object) throw new Error("No zip");
  return readZip(new Uint8Array(await object.arrayBuffer()));
}

describe("the table registry", () => {
  it("lists every table in the schema that has a team_id column", () => {
    const fromSchema = schemaTeamTables().map(tableName).sort();
    const registered = TEAM_TABLES.map((def) => tableName(def.table)).sort();
    expect(registered).toEqual(fromSchema);
  });

  it("names only columns that exist", () => {
    for (const def of TEAM_TABLES) {
      const columns = getTableConfig(def.table).columns.map((column) => column.name);
      for (const name of [...(def.omit ?? []), ...def.personal]) {
        expect(columns, `${tableName(def.table)}.${name}`).toContain(name);
      }
    }
  });

  it("orders deletion so no table is removed before a table that points at it", () => {
    const order = deletionOrder().map(tableName);
    expect(new Set(order).size).toBe(TEAM_TABLES.length);
    for (const [index, table] of deletionOrder().entries()) {
      for (const key of getTableConfig(table).foreignKeys) {
        const target = getTableConfig(key.reference().foreignTable).name;
        if (target === tableName(table) || !order.includes(target)) continue;
        expect(order.indexOf(target), `${tableName(table)} -> ${target}`).toBeGreaterThan(index);
      }
    }
  });

  it("has a message for every new error code", () => {
    for (const code of DATA_CONTROL_ERRORS) expect(knownErrorCodes()).toContain(code);
  });
});

describe("team export", () => {
  it("holds every team table, the team's rows and its files, across many pieces and parts", async () => {
    const team = await makeTeam("Export team");
    const taskId = await addTask(team, "Ship the export");
    const small = await addFile(team, taskId, new TextEncoder().encode("hello"), team.internId);
    // Bigger than one 5 MiB part, so the zip goes up in more than one part and leaves a carry between pieces.
    const big = new Uint8Array(PART_BYTES + 123_457);
    for (let i = 0; i < big.length; i += 4096) big[i] = i % 251;
    const large = await addFile(team, taskId, big, team.adminId, "big.bin");
    const other = await makeTeam("Someone else");
    await addTask(other, "Not theirs");

    const res = await as(team.adminId, "/api/exports", { body: { kind: "team" } });
    expect(res.status).toBe(201);
    const started = dataExportSchema.parse(await res.json());
    expect(started).toMatchObject({ kind: "team", status: "building" });
    expect(await buildAll(started.id, 1024 * 1024)).toBe("ready");

    const entries = await zipOf(team.teamId, started.id);
    const paths = entries.map((entry) => entry.path);
    expect(paths[0]).toBe("README.txt");
    for (const table of schemaTeamTables())
      expect(paths).toContain(`data/${tableName(table)}.json`);
    expect(paths).toContain("data/teams.json");

    const taskRows = entryJson(entries, "data/tasks.json");
    expect(taskRows.map((row) => row.title)).toEqual(["Ship the export"]);
    const memberRows = entryJson(entries, "data/members.json");
    expect(memberRows.map((row) => row.name).sort()).toEqual(["Admin", "Intern", "Member"]);
    // Secrets never leave: sessions keep no token hash, attachments no storage key.
    for (const row of entryJson(entries, "data/attachments.json"))
      expect(row).not.toHaveProperty("r2_key");
    expect(entryJson(entries, "data/teams.json")).toEqual([
      expect.objectContaining({ id: team.teamId, name: "Export team" }),
    ]);

    const smallEntry = entries.find((e) => e.path === `files/task-${taskId}/${small.id}-notes.txt`);
    expect(new TextDecoder().decode(smallEntry?.bytes)).toBe("hello");
    const largeEntry = entries.find((e) => e.path === `files/task-${taskId}/${large.id}-big.bin`);
    expect(largeEntry?.bytes).toEqual(big);

    const [row] = await db().select().from(dataExports).where(eq(dataExports.id, started.id));
    expect(row).toMatchObject({ status: "ready", progress: 100, uploadId: null });
    expect(row?.expiresAt).toBe((row?.readyAt ?? 0) + EXPORT_KEEP_MS);
    // The carry is gone once the zip is complete.
    expect(
      (await env.FILES.list({ prefix: `exports/${team.teamId}/` })).objects.map((o) => o.key),
    ).toEqual([zipKey(team.teamId, started.id)]);
  }, 90_000); // Many tables, pieces and parts: slow when the whole suite runs at once.

  it("downloads from the files host with a short link, and refuses a changed one", async () => {
    const team = await makeTeam("Download team");
    const created = await createExport(env, team.teamId, team.adminId, "team", Date.now());
    expect(await buildAll(created.id)).toBe("ready");

    const linkRes = await as(team.adminId, `/api/exports/${created.id}/link`, { body: {} });
    expect(linkRes.status).toBe(200);
    const link = exportLinkResponseSchema.parse(await linkRes.json());
    const url = new URL(link.url);
    expect(url.origin).toBe(env.FILES_ORIGIN);
    const download = await fetchWorker(link.url);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/zip");
    expect(download.headers.get("content-disposition")).toMatch(/attachment/);
    expect(readZip(new Uint8Array(await download.arrayBuffer())).length).toBeGreaterThan(40);

    url.searchParams.set("s", `${url.searchParams.get("s")?.slice(0, -2)}AA`);
    expect((await fetchWorker(url.toString())).status).toBe(403);
    // A task file's signature can't open an export, nor the other way round.
    const fileLink = await signFileLink(env, created.id, Date.now(), "file");
    const swapped = new URL(fileLink?.url ?? "");
    swapped.pathname = `/x/${created.id}`;
    expect((await fetchWorker(swapped.toString())).status).toBe(403);
  });

  it("is the owner's alone, and one at a time", async () => {
    const team = await makeTeam("Owner only");
    for (const who of [team.memberId, team.internId]) {
      expect((await as(who, "/api/exports", { body: { kind: "team" } })).status).toBe(404);
      expect((await as(who, "/api/exports?kind=team")).status).toBe(404);
    }
    const first = await as(team.adminId, "/api/exports", { body: { kind: "team" } });
    expect(first.status).toBe(201);
    const second = await as(team.adminId, "/api/exports", { body: { kind: "team" } });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual(errorBody("export_in_progress"));

    const other = await makeTeam("Other owner");
    const { id } = dataExportSchema.parse(await first.json());
    expect((await as(other.adminId, `/api/exports/${id}/continue`, { body: {} })).status).toBe(404);
    expect((await as(other.adminId, `/api/exports/${id}/link`, { body: {} })).status).toBe(404);
  });

  it("stops after 3 in a day", async () => {
    const team = await makeTeam("Limit");
    for (let i = 0; i < 3; i += 1) {
      const res = await as(team.internId, "/api/exports", { body: { kind: "personal" } });
      expect(res.status).toBe(201);
      await buildAll(dataExportSchema.parse(await res.json()).id);
    }
    const fourth = await as(team.internId, "/api/exports", { body: { kind: "personal" } });
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual(errorBody("export_limit"));
  });

  it("fails cleanly when a file changes while it is read", async () => {
    const team = await makeTeam("Changing");
    const taskId = await addTask(team);
    const file = await addFile(team, taskId, new Uint8Array(3 * 1024 * 1024).fill(7), team.adminId);
    const created = await createExport(env, team.teamId, team.adminId, "team", Date.now());
    let result = "more";
    for (let i = 0; i < 100 && result === "more"; i += 1) {
      const [row] = await db().select().from(dataExports).where(eq(dataExports.id, created.id));
      const state = row?.state as { fileId: string | null; fileOffset: number };
      if (state.fileId === file.id && state.fileOffset > 0) {
        await env.FILES.put(file.r2Key, new Uint8Array(10));
      }
      result = await runExportPiece(env, created.id, Date.now(), 1024 * 1024);
    }
    expect(result).toBe("failed");
    expect((await env.FILES.list({ prefix: `exports/${team.teamId}/` })).objects).toEqual([]);
  });

  it("is deleted by the cron once it expires", async () => {
    const team = await makeTeam("Expiring");
    const created = await createExport(env, team.teamId, team.adminId, "team", Date.now());
    await buildAll(created.id);
    await runExportJobs(env, Date.now() + EXPORT_KEEP_MS + 1000, 1024);
    const [row] = await db().select().from(dataExports).where(eq(dataExports.id, created.id));
    expect(row?.status).toBe("expired");
    expect(await env.FILES.head(zipKey(team.teamId, created.id))).toBeNull();
    expect((await as(team.adminId, `/api/exports/${created.id}/link`, { body: {} })).status).toBe(
      409,
    );
  });
});

describe("personal export", () => {
  it("holds only what is about the person", async () => {
    const team = await makeTeam("Personal");
    const mine = await addTask(team, "Mine", team.internId);
    await addTask(team, "Not mine", team.memberId);
    await addFile(team, mine, new TextEncoder().encode("theirs"), team.memberId, "theirs.txt");
    const own = await addFile(
      team,
      mine,
      new TextEncoder().encode("mine"),
      team.internId,
      "mine.txt",
    );
    await userFor(team.internId);
    await db()
      .insert(notifications)
      .values({
        id: ulidLike(),
        teamId: team.teamId,
        memberId: team.memberId,
        kind: "x",
        title: "Someone else's inbox",
        createdAt: Date.now(),
      } as typeof notifications.$inferInsert);

    const res = await as(team.internId, "/api/exports", { body: { kind: "personal" } });
    expect(res.status).toBe(201);
    const { id } = dataExportSchema.parse(await res.json());
    expect(await buildAll(id)).toBe("ready");
    const entries = await zipOf(team.teamId, id);
    expect(entryJson(entries, "data/tasks.json").map((row) => row.title)).toEqual(["Mine"]);
    expect(entryJson(entries, "data/members.json").map((row) => row.id)).toEqual([team.internId]);
    expect(entryJson(entries, "data/notifications.json")).toEqual([]);
    expect(entryJson(entries, "data/users.json")).toHaveLength(1);
    expect(entries.filter((e) => e.path.startsWith("files/")).map((e) => e.path)).toEqual([
      `files/task-${mine}/${own.id}-mine.txt`,
    ]);

    // Nobody else sees it, the owner included.
    const list = dataExportListSchema.parse(
      await (await as(team.adminId, "/api/exports?kind=personal")).json(),
    );
    expect(list.exports).toEqual([]);
    expect((await as(team.adminId, `/api/exports/${id}/link`, { body: {} })).status).toBe(404);
  });
});

describe("deleting a team", () => {
  it("needs the team's name, and no running subscription", async () => {
    const team = await makeTeam("Careful Co");
    const wrong = await as(team.adminId, "/api/team/deletion", {
      body: { confirm: "Careless Co" },
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual(errorBody("team_name_mismatch"));
    for (const who of [team.memberId, team.internId]) {
      expect(
        (await as(who, "/api/team/deletion", { body: { confirm: "Careful Co" } })).status,
      ).toBe(404);
    }
    await db().update(teams).set({ billingStatus: "active" }).where(eq(teams.id, team.teamId));
    const paying = await as(team.adminId, "/api/team/deletion", {
      body: { confirm: "careful co " },
    });
    expect(paying.status).toBe(409);
    expect(await paying.json()).toEqual(errorBody("billing_still_active"));
  });

  it("closes the team for 30 days, and undo opens it again", async () => {
    const team = await makeTeam("Closing");
    const before = Date.now();
    const res = await as(team.adminId, "/api/team/deletion", { body: { confirm: "Closing" } });
    expect(res.status).toBe(200);
    const { deletion } = teamDeletionResponseSchema.parse(await res.json());
    expect(deletion?.dueAt).toBeGreaterThanOrEqual(before + TEAM_DELETION_GRACE_MS);

    const me = meResponseSchema.parse(await (await as(team.internId, "/api/me")).json());
    expect(me.deletion).toEqual(deletion);
    const blocked = await as(team.internId, "/api/home");
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual(errorBody("team_deleting"));
    expect((await as(team.adminId, "/api/home")).status).toBe(200);
    const write = await as(team.adminId, "/api/projects", { body: { name: "New" } });
    expect(write.status).toBe(409);
    expect((await as(team.adminId, "/api/exports", { body: { kind: "team" } })).status).toBe(201);
    // Anyone can still take their own data with them; the team export stays the owner's.
    expect((await as(team.internId, "/api/exports", { body: { kind: "personal" } })).status).toBe(
      201,
    );
    expect((await as(team.internId, "/api/exports", { body: { kind: "team" } })).status).toBe(404);

    const undo = await as(team.adminId, "/api/team/deletion", { method: "DELETE" });
    expect(teamDeletionResponseSchema.parse(await undo.json()).deletion).toBeNull();
    expect((await as(team.internId, "/api/home")).status).toBe(200);
  });

  it("can't be undone once the 30 days are over", async () => {
    const team = await makeTeam("Gone soon");
    await as(team.adminId, "/api/team/deletion", { body: { confirm: "Gone soon" } });
    await db()
      .update(teams)
      .set({ deletionDueAt: Date.now() - 1 })
      .where(eq(teams.id, team.teamId));
    expect((await as(team.adminId, "/api/team/deletion", { method: "DELETE" })).status).toBe(401);
    expect((await as(team.internId, "/api/me")).status).toBe(401);
  });
});

describe("erasing a former member", () => {
  it("removes their details and keeps the team's work", async () => {
    const team = await makeTeam("Erase");
    const leaver = await team.addMember(
      "Priya Shah",
      "member",
      "active",
      null,
      "priya@example.com",
    );
    const { userId } = await userFor(leaver);
    await as(leaver, "/api/me");
    const taskId = await addTask(team, "Their task", leaver);
    const captureId = ulidLike();
    await db()
      .insert(captures)
      .values({
        id: captureId,
        teamId: team.teamId,
        memberId: leaver,
        title: "private",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as typeof captures.$inferInsert);
    const draftKey = `team/${team.teamId}/capture/${captureId}/f1`;
    await env.FILES.put(draftKey, "draft file");
    await db().insert(captureFiles).values({
      id: ulidLike(),
      teamId: team.teamId,
      captureId,
      memberId: leaver,
      r2Key: draftKey,
      filename: "d.txt",
      size: 10,
      type: "text/plain",
      createdAt: Date.now(),
    });

    const active = await as(team.adminId, `/api/members/${leaver}/erase`, {
      body: { confirm: "Priya Shah" },
    });
    expect(active.status).toBe(409);
    expect(await active.json()).toEqual(errorBody("erase_needs_removal"));
    expect((await as(team.adminId, `/api/members/${leaver}/revoke`, { body: {} })).status).toBe(
      200,
    );
    expect(
      (await as(team.memberId, `/api/members/${leaver}/erase`, { body: { confirm: "Priya Shah" } }))
        .status,
    ).toBe(404);
    const wrong = await as(team.adminId, `/api/members/${leaver}/erase`, {
      body: { confirm: "Priya" },
    });
    expect(await wrong.json()).toEqual(errorBody("erase_name_mismatch"));
    const ok = await as(team.adminId, `/api/members/${leaver}/erase`, {
      body: { confirm: "priya shah" },
    });
    expect(ok.status).toBe(200);

    const [row] = await db().select().from(members).where(eq(members.id, leaver));
    expect(row).toMatchObject({ name: FORMER_MEMBER_NAME, email: null, userId: null });
    expect(row?.erasedAt).not.toBeNull();
    expect(await db().select().from(sessions).where(eq(sessions.memberId, leaver))).toEqual([]);
    expect(await db().select().from(captures).where(eq(captures.memberId, leaver))).toEqual([]);
    expect(await env.FILES.head(draftKey)).toBeNull();
    expect(await db().select().from(users).where(eq(users.id, userId))).toEqual([]);
    const [task] = await db()
      .select({ assigneeId: tasks.assigneeId })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.teamId, team.teamId)));
    expect(task?.assigneeId).toBe(leaver);

    const restore = await as(team.adminId, `/api/members/${leaver}/restore`, { body: {} });
    expect(restore.status).toBe(409);
    expect(await restore.json()).toEqual(errorBody("member_erased"));
  });
});
