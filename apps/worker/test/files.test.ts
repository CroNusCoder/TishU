import { env, exports } from "cloudflare:workers";
import type { TaskDetail } from "@tishu/shared";
import { MAX_FILE_BYTES } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { attachments, tasks, teams } from "../src/db/schema";
import { as, db, errorBody, makeTeam, signIn } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const tokens = new Map<string, string>();

async function tokenFor(memberId: string) {
  let token = tokens.get(memberId);
  if (!token) {
    token = (await signIn(memberId)).token;
    tokens.set(memberId, token);
  }
  return token;
}

/** A raw upload: the body is the file, and JSON rules don't apply. */
async function upload(
  who: string,
  taskId: string,
  {
    body = "hello",
    type = "text/plain",
    name = "notes.txt",
    headers = {},
  }: {
    body?: BodyInit;
    type?: string;
    name?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return exports.default.fetch(`https://tishu.test/api/tasks/${taskId}/files`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await tokenFor(who)}`,
      "content-type": type,
      "x-filename": encodeURIComponent(name),
      ...headers,
    },
    body,
  });
}

async function uploaded(who: string, taskId: string, options?: Parameters<typeof upload>[2]) {
  const res = await upload(who, taskId, options);
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; filename: string; size: number };
}

async function addTask(team: Team, projectId = team.projectA) {
  const res = await as(team.adminId, "/api/tasks", { body: { projectId, title: "T" } });
  return ((await res.json()) as { id: string }).id;
}

const r2Keys = async (prefix: string) =>
  (await env.FILES.list({ prefix })).objects.map((object) => object.key);

beforeEach(async () => {
  await db().run("DELETE FROM join_attempts");
});

describe("uploading", () => {
  it("streams into R2 at team/<id>/task/<id>/<file id>, and the task lists it", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const file = await uploaded(team.internId, taskId, {
      body: "the contents",
      name: "My notes.txt",
    });
    expect(file).toMatchObject({ filename: "My notes.txt", size: 12 });

    expect(await r2Keys(`team/${team.teamId}/task/${taskId}/`)).toEqual([
      `team/${team.teamId}/task/${taskId}/${file.id}`,
    ]);

    const res = await as(team.adminId, `/api/tasks/${taskId}`);
    const task = (await res.json()) as TaskDetail;
    expect(task.files).toEqual([
      expect.objectContaining({
        id: file.id,
        filename: "My notes.txt",
        size: 12,
        type: "text/plain",
        uploadedByName: "Intern",
      }),
    ]);
  });

  it.each([
    ["image/png", "a.png"],
    ["image/jpeg", "a.jpg"],
    ["application/pdf", "a.pdf"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a.docx"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a.xlsx"],
    ["application/vnd.ms-powerpoint", "a.ppt"],
    ["application/zip", "a.zip"],
    ["text/plain;charset=utf-8", "a.txt"],
    ["text/csv", "a.csv"],
  ])("accepts %s", async (type, name) => {
    const team = await makeTeam();
    expect((await upload(team.adminId, await addTask(team), { type, name })).status).toBe(201);
  });

  it.each([
    ["text/html", "page.html"],
    ["image/svg+xml", "logo.svg"],
    ["application/javascript", "run.js"],
    ["application/octet-stream", "mystery.bin"],
    ["application/x-msdownload", "virus.exe"],
    ["application/json", "data.json"],
  ])("refuses %s", async (type, name) => {
    const team = await makeTeam();
    const res = await upload(team.adminId, await addTask(team), { type, name });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(errorBody("file_type"));
  });

  it("takes exactly 25 MB, and refuses a byte more without storing it", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const atLimit = await upload(team.adminId, taskId, {
      body: new Uint8Array(MAX_FILE_BYTES),
      type: "application/zip",
      name: "big.zip",
    });
    expect(atLimit.status).toBe(201);

    const over = await upload(team.adminId, taskId, {
      body: new Uint8Array(MAX_FILE_BYTES + 1),
      type: "application/zip",
      name: "too-big.zip",
    });
    expect(over.status).toBe(413);
    const rows = await db().select().from(attachments).where(eq(attachments.taskId, taskId));
    expect(rows.map((row) => row.filename)).toEqual(["big.zip"]);
    expect(await r2Keys(`team/${team.teamId}/task/${taskId}/`)).toHaveLength(1);
  });

  it("the 256 KB limit still holds everywhere else", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "x".repeat(300 * 1024) },
    });
    expect(res.status).toBe(413);
  });

  it("refuses an upload of no known size", async () => {
    const team = await makeTeam();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("hi"));
        controller.close();
      },
    });
    const res = await upload(team.adminId, await addTask(team), { body: stream });
    expect(res.status).toBe(400);
  });

  it("marks the team as changed", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    await db().update(teams).set({ changedAt: 1 }).where(eq(teams.id, team.teamId));
    await uploaded(team.adminId, taskId);
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBeGreaterThan(1);
  });

  it("is rate-limited per person: 30 an hour, and others aren't affected", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    for (let i = 0; i < 30; i += 1) {
      expect((await upload(team.internId, taskId, { name: `${i}.txt` })).status).toBe(201);
    }
    const res = await upload(team.internId, taskId, { name: "31.txt" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(errorBody("too_many_uploads"));
    expect((await upload(team.adminId, taskId)).status).toBe(201);
  });

  it("a refused upload doesn't use up an attempt", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    for (let i = 0; i < 31; i += 1) {
      await upload(team.internId, taskId, { type: "text/html" });
    }
    expect((await upload(team.internId, taskId)).status).toBe(201);
  });
});

describe("the same checks as any write", () => {
  it("needs a session", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const res = await exports.default.fetch(`https://tishu.test/api/tasks/${taskId}/files`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    expect(res.status).toBe(401);
  });

  it("refuses another site, even for this route that doesn't need JSON", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const res = await upload(team.adminId, taskId, {
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(errorBody("bad_origin"));
  });

  it("only this exact path skips the JSON rule", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    for (const path of [`/api/tasks/${taskId}/comments`, `/api/tasks/${taskId}/files/extra`]) {
      const res = await exports.default.fetch(`https://tishu.test${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${await tokenFor(team.adminId)}`,
          "content-type": "text/plain",
        },
        body: "x",
      });
      expect(res.status, path).toBe(415);
    }
  });
});

describe("blocked across teams and projects", () => {
  it("nobody can upload to a task they can't see", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const hidden = await addTask(team, team.projectB);
    expect((await upload(team.internId, hidden)).status).toBe(404);
    expect((await upload(other.adminId, hidden)).status).toBe(404);
    expect(await r2Keys(`team/${team.teamId}/task/${hidden}/`)).toEqual([]);
  });

  it("nobody can download or delete a file from a task they can't see", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team, team.projectB), {
      body: "secret",
    });

    for (const who of [team.internId, team.memberId, other.adminId]) {
      const read = await as(who, `/api/files/${file.id}`);
      expect(read.status).toBe(404);
      expect(await read.text()).not.toContain("secret");
      const removed = await as(who, `/api/files/${file.id}`, { method: "DELETE", body: {} });
      expect(removed.status).toBe(404);
    }
    expect((await as(team.adminId, `/api/files/${file.id}`)).status).toBe(200);
  });

  it("needs a session to download: there are no public links", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team));
    const res = await exports.default.fetch(`https://tishu.test/api/files/${file.id}`);
    expect(res.status).toBe(401);
  });

  it("losing access to the project loses the file", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team));
    expect((await as(team.internId, `/api/files/${file.id}`)).status).toBe(200);
    await db().run(`DELETE FROM project_access WHERE member_id = '${team.internId}'`);
    expect((await as(team.internId, `/api/files/${file.id}`)).status).toBe(404);
  });

  it("an archived task's file goes with it", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const file = await uploaded(team.adminId, taskId);
    await db().update(tasks).set({ archivedAt: 1 }).where(eq(tasks.id, taskId));
    expect((await as(team.adminId, `/api/files/${file.id}`)).status).toBe(404);
  });

  it("strange ids are a plain 404", async () => {
    const team = await makeTeam();
    expect((await as(team.adminId, "/api/files/..%2f..%2fsecret")).status).toBe(404);
    expect((await as(team.adminId, "/api/files/nope")).status).toBe(404);
  });
});

describe("downloading", () => {
  it("returns the file with the right type", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.internId, await addTask(team), {
      body: "a,b\n1,2",
      type: "text/csv",
      name: "data.csv",
    });
    const res = await as(team.internId, `/api/files/${file.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv");
    expect(await res.text()).toBe("a,b\n1,2");
  });

  it("non-images download; images show", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const pdf = await uploaded(team.adminId, taskId, {
      type: "application/pdf",
      name: "a.pdf",
    });
    const png = await uploaded(team.adminId, taskId, { type: "image/png", name: "a.png" });
    const text = await uploaded(team.adminId, taskId, { type: "text/plain", name: "a.txt" });

    const header = async (id: string) =>
      (await as(team.adminId, `/api/files/${id}`)).headers.get("content-disposition");
    expect(await header(pdf.id)).toMatch(/^attachment;/);
    expect(await header(text.id)).toMatch(/^attachment;/);
    expect(await header(png.id)).toMatch(/^inline;/);
  });

  it("can't run as part of the site, and is never cached", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team));
    const res = await as(team.adminId, `/api/files/${file.id}`);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("filenames", () => {
  it.each([
    ["../../etc/passwd", "passwd"],
    ["C:\\Windows\\evil.txt", "evil.txt"],
    ["..", "file"],
    ["", "file"],
    ["line\r\nbreak.txt", "linebreak.txt"],
  ])("cleans %j", async (name, expected) => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), { name });
    expect(file.filename).toBe(expected);
  });

  it("keeps the extension when a long name is cut", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), {
      name: `${"x".repeat(300)}.pdf`,
      type: "application/pdf",
    });
    expect(file.filename).toHaveLength(200);
    expect(file.filename.endsWith(".pdf")).toBe(true);
  });

  it("can't add a header or break out of the quotes", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), {
      name: 'a"; filename="evil.exe',
    });
    const res = await as(team.adminId, `/api/files/${file.id}`);
    const header = res.headers.get("content-disposition") ?? "";
    expect(header.match(/filename="[^"]*"/g)).toHaveLength(1);
    expect(header).toContain(`filename*=UTF-8''`);
  });

  it("keeps names in other languages", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), { name: "தமிழ் notes.txt" });
    expect(file.filename).toBe("தமிழ் notes.txt");
    const res = await as(team.adminId, `/api/files/${file.id}`);
    expect(res.headers.get("content-disposition")).toContain(encodeURIComponent("தமிழ்"));
  });

  it("refuses a badly encoded name", async () => {
    const team = await makeTeam();
    const res = await upload(team.adminId, await addTask(team), {
      headers: { "x-filename": "%E0%A4%A" },
    });
    expect(res.status).toBe(400);
  });
});

describe("deleting", () => {
  const remove = (who: string, id: string) =>
    as(who, `/api/files/${id}`, { method: "DELETE", body: {} });

  it("the uploader can, and it leaves R2 and the task", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const file = await uploaded(team.internId, taskId);
    expect((await remove(team.internId, file.id)).status).toBe(200);
    expect(await r2Keys(`team/${team.teamId}/task/${taskId}/`)).toEqual([]);
    expect((await as(team.adminId, `/api/files/${file.id}`)).status).toBe(404);
    const res = await as(team.adminId, `/api/tasks/${taskId}`);
    expect(((await res.json()) as TaskDetail).files).toEqual([]);
  });

  it("an admin can", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.internId, await addTask(team));
    expect((await remove(team.adminId, file.id)).status).toBe(200);
  });

  it("someone else who can see the task can't", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const file = await uploaded(team.internId, await addTask(team));
    expect((await remove(team.memberId, file.id)).status).toBe(403);
    expect((await as(team.memberId, `/api/files/${file.id}`)).status).toBe(200);
  });
});
