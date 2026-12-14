import { env } from "cloudflare:workers";
import {
  type Capture,
  type CaptureFile,
  type CapturesResponse,
  type FileLinkResponse,
  MAX_CAPTURE_FILES,
  MAX_CAPTURES,
  type TaskDetail,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { liveChangeFor } from "../src/live/announce";
import { attachments, captureFiles, captures, teams } from "../src/db/schema";
import { as, db, errorBody, fetchWorker, makeTeam, signIn } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function capture(who: string, title = "Fix the signup form", details?: string) {
  const res = await as(who, "/api/captures", { body: { title, details } });
  expect(res.status).toBe(201);
  return (await res.json()) as Capture;
}

async function attach(who: string, captureId: string, name = "screenshot.png") {
  const { token } = await signIn(who);
  return fetchWorker(`https://tishu.test/api/captures/${captureId}/files`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "image/png",
      "x-filename": encodeURIComponent(name),
    },
    body: PNG,
  });
}

async function attached(who: string, captureId: string) {
  const res = await attach(who, captureId);
  expect(res.status).toBe(201);
  return (await res.json()) as CaptureFile;
}

const list = async (who: string) =>
  ((await (await as(who, "/api/captures")).json()) as CapturesResponse).captures;

/** Rows in the search index that mention this id or team. It's a full-text table, so plain SQL reads it. */
const searchRows = async (column: "team_id" | "ref_id", value: string) =>
  (await env.DB.prepare(`SELECT ref_id FROM search_index WHERE ${column} = ?`).bind(value).all())
    .results;

const storage = async (teamId: string) =>
  (await db().select({ bytes: teams.storageBytes }).from(teams).where(eq(teams.id, teamId)))[0]
    ?.bytes;

beforeEach(async () => {
  await db().run("DELETE FROM join_attempts");
});

describe("captured drafts are private", () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });

  it("lists only your own drafts, newest first", async () => {
    await capture(team.internId, "First");
    await capture(team.internId, "Second");
    await capture(team.adminId, "The owner's");
    expect((await list(team.internId)).map((c) => c.title)).toEqual(["Second", "First"]);
    expect((await list(team.adminId)).map((c) => c.title)).toEqual(["The owner's"]);
  });

  it("gives someone else's draft, even the owner's view of an intern's, a 404 like one that doesn't exist", async () => {
    const draft = await capture(team.internId);
    const file = await attached(team.internId, draft.id);
    for (const who of [team.adminId, team.memberId]) {
      expect(
        (await as(who, `/api/captures/${draft.id}`, { method: "PATCH", body: { title: "x" } }))
          .status,
      ).toBe(404);
      expect((await as(who, `/api/captures/${draft.id}`, { method: "DELETE" })).status).toBe(404);
      expect((await attach(who, draft.id)).status).toBe(404);
      expect((await as(who, `/api/captures/${draft.id}/files/${file.id}`)).status).toBe(404);
      // Nor through the task files route, or by turning it into a task of theirs.
      expect((await as(who, `/api/files/${file.id}`)).status).toBe(404);
      const promote = await as(who, "/api/tasks", {
        body: { projectId: team.projectA, title: "Mine now", captureId: draft.id },
      });
      expect(promote.status).toBe(404);
    }
    expect(await list(team.internId)).toHaveLength(1);
  });

  it("gives another team's draft a 404", async () => {
    const other = await makeTeam("Other");
    const draft = await capture(other.adminId);
    const res = await as(team.adminId, `/api/captures/${draft.id}`, {
      method: "PATCH",
      body: { title: "x" },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));
  });

  it("is closed to guests", async () => {
    const guestId = await team.addMember("Guest", "guest");
    expect((await as(guestId, "/api/captures")).status).toBe(404);
    expect((await as(guestId, "/api/captures", { body: { title: "x" } })).status).toBe(404);
  });

  it("never reaches search or the team's live room", async () => {
    const draft = await capture(team.internId, "Secret plan for the launch");
    await attached(team.internId, draft.id);
    expect(await searchRows("team_id", team.teamId)).toEqual([]);
    expect(liveChangeFor(`/api/captures/${draft.id}`).event).toBeNull();
    expect(liveChangeFor("/api/captures").event).toBeNull();
  });

  it("is edited and deleted by its writer, files and all", async () => {
    const draft = await capture(team.internId, "Typo", "notes");
    const file = await attached(team.internId, draft.id);
    const before = await storage(team.teamId);
    expect(before).toBe(PNG.length);

    const edited = await as(team.internId, `/api/captures/${draft.id}`, {
      method: "PATCH",
      body: { title: "Fixed", details: null },
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      title: "Fixed",
      details: null,
      files: [{ id: file.id }],
    });

    const gone = await as(team.internId, `/api/captures/${draft.id}`, { method: "DELETE" });
    expect(gone.status).toBe(200);
    expect(await list(team.internId)).toEqual([]);
    expect(await db().select().from(captureFiles).where(eq(captureFiles.id, file.id))).toEqual([]);
    expect(
      (await env.FILES.list({ prefix: `team/${team.teamId}/capture/${draft.id}/` })).objects,
    ).toEqual([]);
    expect(await storage(team.teamId)).toBe(0);
  });

  it("opens a draft's file through a signed link, for its writer only", async () => {
    const draft = await capture(team.internId);
    const file = await attached(team.internId, draft.id);
    const res = await as(team.internId, `/api/captures/${draft.id}/files/${file.id}`);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as FileLinkResponse;
    expect(new URL(url).origin).toBe(env.FILES_ORIGIN);
    const download = await fetchWorker(url);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(PNG);
  });

  it("checks uploads to a draft like any other: type and content", async () => {
    const draft = await capture(team.internId);
    const { token } = await signIn(team.internId);
    const res = await fetchWorker(`https://tishu.test/api/captures/${draft.id}/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "image/png",
        "x-filename": "fake.png",
      },
      body: "<html>not a picture</html>",
    });
    expect(res.status).toBe(415);
  });

  it(`keeps a draft to ${MAX_CAPTURE_FILES} files and a member to ${MAX_CAPTURES} drafts`, async () => {
    const draft = await capture(team.internId);
    for (let i = 0; i < MAX_CAPTURE_FILES; i += 1) await attached(team.internId, draft.id);
    const over = await attach(team.internId, draft.id);
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("too_many_capture_files"));

    const now = Date.now();
    const rows = Array.from({ length: MAX_CAPTURES - 1 }, (_, i) => ({
      id: ulid(now + i),
      teamId: team.teamId,
      memberId: team.internId,
      title: `Draft ${i}`,
      createdAt: now,
      updatedAt: now,
    }));
    // D1 takes 100 bound values a statement.
    for (let i = 0; i < rows.length; i += 14) {
      await db()
        .insert(captures)
        .values(rows.slice(i, i + 14));
    }
    const full = await as(team.internId, "/api/captures", { body: { title: "One more" } });
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual(errorBody("too_many_captures"));
    // Someone else's list is their own.
    await capture(team.adminId);
  });
});

describe("making a draft into a task", () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });

  it("creates the task with the files, and the draft is gone", async () => {
    const draft = await capture(team.internId, "Signup form breaks on Safari");
    const file = await attached(team.internId, draft.id);
    const bytesBefore = await storage(team.teamId);

    const res = await as(team.internId, "/api/tasks", {
      body: {
        projectId: team.projectA,
        title: "Signup form breaks on Safari",
        details: "Seen on an iPhone",
        captureId: draft.id,
      },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const task = (await (await as(team.internId, `/api/tasks/${id}`)).json()) as TaskDetail;
    expect(task.files).toMatchObject([
      { id: file.id, filename: "screenshot.png", uploadedBy: team.internId },
    ]);
    expect(await list(team.internId)).toEqual([]);
    expect(await db().select().from(captureFiles).where(eq(captureFiles.id, file.id))).toEqual([]);
    // The same object in R2, now a task's file: nothing copied, nothing counted twice.
    const [row] = await db().select().from(attachments).where(eq(attachments.id, file.id));
    expect(row?.r2Key).toBe(`team/${team.teamId}/capture/${draft.id}/${file.id}`);
    expect(await env.FILES.head(row?.r2Key ?? "")).not.toBeNull();
    expect(await storage(team.teamId)).toBe(bytesBefore);

    // Others who see the project see the task and its file now.
    expect((await as(team.adminId, `/api/files/${file.id}`)).status).toBe(200);
    expect(await searchRows("ref_id", file.id)).toHaveLength(1);
  });

  it("refuses a project they can't see and leaves the draft as it was", async () => {
    const draft = await capture(team.internId);
    await attached(team.internId, draft.id);
    const res = await as(team.internId, "/api/tasks", {
      body: { projectId: team.projectB, title: "Elsewhere", captureId: draft.id },
    });
    expect(res.status).toBe(404);
    expect(await list(team.internId)).toMatchObject([{ id: draft.id, files: [{}] }]);
  });

  it("can't be used twice", async () => {
    const draft = await capture(team.internId);
    const body = { projectId: team.projectA, title: "Once", captureId: draft.id };
    expect((await as(team.internId, "/api/tasks", { body })).status).toBe(201);
    expect((await as(team.internId, "/api/tasks", { body })).status).toBe(404);
  });
});

describe("a share that gets past the service worker", () => {
  it("is sent back to the capture page without reading the body", async () => {
    const res = await fetchWorker("https://tishu.test/capture", {
      method: "POST",
      body: new FormData(),
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/capture?retry=1");
  });
});
