import { env } from "cloudflare:workers";
import type { FileLinkResponse, TaskDetail } from "@tishu/shared";
import { FILE_LINK_TTL_MS, MAX_FILE_BYTES } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { attachments, tasks, teams } from "../src/db/schema";
import { as, db, errorBody, fetchWorker, makeTeam, signIn } from "./helpers";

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

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
    ),
  );

/** The first bytes a real file of each type starts with, so uploads pass the content check. */
const SAMPLES: Record<string, Uint8Array> = {
  "image/png": bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "rest of the image"),
  "image/jpeg": bytes([0xff, 0xd8, 0xff, 0xe0], "rest of the image"),
  "image/gif": bytes("GIF89a", "rest"),
  "image/webp": bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 rest"),
  "application/pdf": bytes("%PDF-1.7\n", "rest of the document"),
  "application/zip": bytes([0x50, 0x4b, 0x03, 0x04], "rest of the archive"),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": bytes(
    [0x50, 0x4b, 0x03, 0x04],
    "word/document.xml",
  ),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": bytes(
    [0x50, 0x4b, 0x03, 0x04],
    "xl/workbook.xml",
  ),
  "application/vnd.ms-powerpoint": bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], "rest"),
};

/** A raw upload: the body is the file, and JSON rules don't apply. */
async function upload(
  who: string,
  taskId: string,
  {
    type = "text/plain",
    body = SAMPLES[type] ?? "hello",
    name = "notes.txt",
    headers = {},
  }: {
    body?: BodyInit;
    type?: string;
    name?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return fetchWorker(`https://tishu.test/api/tasks/${taskId}/files`, {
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

/** Asks the API for a signed link, the way the web app does. */
async function linkFor(who: string, id: string) {
  const res = await as(who, `/api/files/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as FileLinkResponse;
}

/** Opens the file the way a browser would: on the files hostname, with no cookie or token. */
async function download(who: string, id: string) {
  return fetchWorker((await linkFor(who, id)).url);
}

async function addTask(team: Team, projectId = team.projectA) {
  const res = await as(team.adminId, "/api/tasks", { body: { projectId, title: "T" } });
  return ((await res.json()) as { id: string }).id;
}

const zipOf = (size: number) => {
  const file = new Uint8Array(size);
  file.set([0x50, 0x4b, 0x03, 0x04]);
  return file;
};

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
      body: zipOf(MAX_FILE_BYTES),
      type: "application/zip",
      name: "big.zip",
    });
    expect(atLimit.status).toBe(201);

    const over = await upload(team.adminId, taskId, {
      body: zipOf(MAX_FILE_BYTES + 1),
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
    const res = await fetchWorker(`https://tishu.test/api/tasks/${taskId}/files`, {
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
      const res = await fetchWorker(`https://tishu.test${path}`, {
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
    const res = await fetchWorker(`https://tishu.test/api/files/${file.id}`);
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
  it("the API gives a short-lived link on the files hostname, never the file", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.internId, await addTask(team), { body: "secret words" });
    const before = Date.now();
    const res = await as(team.internId, `/api/files/${file.id}`);
    expect(res.headers.get("content-type")).toContain("application/json");
    const text = await res.text();
    expect(text).not.toContain("secret words");
    const link = JSON.parse(text) as FileLinkResponse;
    const url = new URL(link.url);
    expect(url.origin).toBe(env.FILES_ORIGIN);
    expect(url.pathname).toBe(`/f/${file.id}`);
    expect(link.expiresAt).toBeGreaterThanOrEqual(before + FILE_LINK_TTL_MS - 1000);
    expect(link.expiresAt).toBeLessThanOrEqual(Date.now() + FILE_LINK_TTL_MS);
  });

  it("returns the file with the right type", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.internId, await addTask(team), {
      body: "a,b\n1,2",
      type: "text/csv",
      name: "data.csv",
    });
    const res = await download(team.internId, file.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv");
    expect(await res.text()).toBe("a,b\n1,2");
  });

  it("non-images download; images show", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const pdf = await uploaded(team.adminId, taskId, { type: "application/pdf", name: "a.pdf" });
    const text = await uploaded(team.adminId, taskId, { type: "text/plain", name: "a.txt" });
    const zip = await uploaded(team.adminId, taskId, { type: "application/zip", name: "a.zip" });
    const header = async (id: string) =>
      (await download(team.adminId, id)).headers.get("content-disposition");
    expect(await header(pdf.id)).toMatch(/^attachment;/);
    expect(await header(text.id)).toMatch(/^attachment;/);
    expect(await header(zip.id)).toMatch(/^attachment;/);
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      const image = await uploaded(team.adminId, taskId, { type, name: "a.img" });
      expect(await header(image.id), type).toMatch(/^inline;/);
    }
  });

  it("can't run as anything, is never cached, and sets no cookie", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team));
    const res = await download(team.adminId, file.id);
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("the link works without a session, so a new tab can open it", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), { body: "the contents" });
    const { url } = await linkFor(team.adminId, file.id);
    const res = await fetchWorker(url);
    expect(await res.text()).toBe("the contents");
  });
});

describe("signed links", () => {
  async function linkParts() {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const file = await uploaded(team.adminId, taskId, { body: "first" });
    const other = await uploaded(team.adminId, taskId, { body: "second" });
    const url = new URL((await linkFor(team.adminId, file.id)).url);
    return { team, file, other, url };
  }

  const refused = async (url: URL | string) => {
    const res = await fetchWorker(String(url));
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).not.toContain("first");
    expect(text).not.toContain("second");
    return res;
  };

  it("an expired link is refused", async () => {
    const { url } = await linkParts();
    const expiry = Number(url.searchParams.get("e"));
    const real = Date.now;
    Date.now = () => expiry + 1;
    try {
      await refused(url);
    } finally {
      Date.now = real;
    }
  });

  it("changing the expiry breaks the signature", async () => {
    const { url } = await linkParts();
    url.searchParams.set("e", String(Number(url.searchParams.get("e")) + 60_000));
    await refused(url);
  });

  it("an expiry too far ahead is refused even if signed", async () => {
    const { url } = await linkParts();
    const real = Date.now;
    // A link minted now, checked as if it were an hour ago: it lives longer than any link should.
    Date.now = () => real() - 60 * 60 * 1000;
    try {
      await refused(url);
    } finally {
      Date.now = real;
    }
  });

  it("a signature changed by one character is refused", async () => {
    const { url } = await linkParts();
    const sig = url.searchParams.get("s") ?? "";
    url.searchParams.set("s", (sig[0] === "A" ? "B" : "A") + sig.slice(1));
    await refused(url);
  });

  it("a missing or short signature is refused", async () => {
    const { url } = await linkParts();
    const short = new URL(url);
    short.searchParams.set("s", "abc");
    await refused(short);
    const none = new URL(url);
    none.searchParams.delete("s");
    await refused(none);
  });

  it("one file's signature doesn't open another file", async () => {
    const { url, other } = await linkParts();
    url.pathname = `/f/${other.id}`;
    await refused(url);
  });

  it("a deleted file's link stops working", async () => {
    const { team, file, url } = await linkParts();
    await as(team.adminId, `/api/files/${file.id}`, { method: "DELETE", body: {} });
    const res = await fetchWorker(String(url));
    expect(res.status).toBe(404);
  });

  it("the files hostname serves nothing else: no pages, no API", async () => {
    const { team } = await linkParts();
    const origin = String(env.FILES_ORIGIN);
    for (const path of ["/", "/index.html", "/tasks", "/api/health", "/api/members", "/f/"]) {
      const res = await fetchWorker(`${origin}${path}`, {
        headers: { authorization: `Bearer ${await tokenFor(team.adminId)}` },
      });
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type"), path).toContain("text/plain");
      expect(res.headers.get("set-cookie"), path).toBeNull();
    }
  });

  it("the app's hostname never serves file bytes", async () => {
    const { file, url } = await linkParts();
    const res = await fetchWorker(`https://tishu.test/f/${file.id}${url.search}`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("first");
  });

  it("without a files hostname set, the API says so plainly", async () => {
    const { team, file } = await linkParts();
    const app = (await import("../src/index")).default;
    const res = await app.fetch(
      new Request(`https://tishu.test/api/files/${file.id}`, {
        headers: {
          authorization: `Bearer ${await tokenFor(team.adminId)}`,
          "cf-connecting-ip": "2001:db8::77",
        },
      }),
      { ...env, FILES_ORIGIN: "" },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual(errorBody("files_not_set_up"));
  });
});

describe("content checks", () => {
  it.each([
    ["image/png", "%PDF-1.7 a pdf dressed as a picture"],
    ["application/pdf", "just words"],
    ["image/jpeg", "<svg onload=alert(1)>"],
    ["text/plain", "<html><script>alert(1)</script></html>"],
    ["text/plain", "  <svg/onload=alert(1)>"],
    ["text/csv", "<?xml version='1.0'?><svg/>"],
    ["application/zip", "MZ an exe"],
  ])("refuses %s whose bytes don't match", async (type, body) => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    const res = await upload(team.adminId, taskId, { type, body, name: "x" });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual(errorBody("file_type"));
    expect(await r2Keys(`team/${team.teamId}/task/${taskId}/`)).toEqual([]);
  });

  it("refuses text with NUL bytes, and an empty file", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    expect(
      (await upload(team.adminId, taskId, { body: bytes("ab", [0], "cd"), name: "a.txt" })).status,
    ).toBe(415);
    // An empty body is refused before the content check.
    expect((await upload(team.adminId, taskId, { body: "", name: "a.txt" })).status).toBe(400);
    expect(await r2Keys(`team/${team.teamId}/task/${taskId}/`)).toEqual([]);
  });

  it("takes markdown, and text in other languages", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team);
    expect(
      (await upload(team.adminId, taskId, { type: "text/markdown", body: "# Notes", name: "a.md" }))
        .status,
    ).toBe(201);
    expect(
      (await upload(team.adminId, taskId, { body: "தமிழ் ".repeat(200), name: "t.txt" })).status,
    ).toBe(201);
  });
});

describe("storage total", () => {
  const used = async (teamId: string) =>
    (await db().select().from(teams).where(eq(teams.id, teamId)))[0]?.storageBytes;

  it("goes up with each upload and down with each delete", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const taskId = await addTask(team);
    expect(await used(team.teamId)).toBe(0);
    const a = await uploaded(team.adminId, taskId, { body: "12345" });
    await uploaded(team.adminId, taskId, { body: "1234567890" });
    expect(await used(team.teamId)).toBe(15);
    await as(team.adminId, `/api/files/${a.id}`, { method: "DELETE", body: {} });
    expect(await used(team.teamId)).toBe(10);
    expect(await used(other.teamId)).toBe(0);
  });

  it("a refused upload adds nothing", async () => {
    const team = await makeTeam();
    await upload(team.adminId, await addTask(team), { type: "image/png", body: "nope" });
    expect(await used(team.teamId)).toBe(0);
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
    const res = await download(team.adminId, file.id);
    const header = res.headers.get("content-disposition") ?? "";
    expect(header.match(/filename="[^"]*"/g)).toHaveLength(1);
    expect(header).toContain(`filename*=UTF-8''`);
  });

  it("keeps names in other languages", async () => {
    const team = await makeTeam();
    const file = await uploaded(team.adminId, await addTask(team), { name: "தமிழ் notes.txt" });
    expect(file.filename).toBe("தமிழ் notes.txt");
    const res = await download(team.adminId, file.id);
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

  it("anyone who may edit the task can: here, the lead whose branch it is", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    await team.own(team.memberId, team.projectA);
    const file = await uploaded(team.internId, await addTask(team));
    expect((await remove(team.memberId, file.id)).status).toBe(200);
  });

  it("someone else who can see the task can't", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const file = await uploaded(team.internId, await addTask(team));
    expect((await remove(team.memberId, file.id)).status).toBe(403);
    expect((await as(team.memberId, `/api/files/${file.id}`)).status).toBe(200);
  });
});

describe("files handed in for review", () => {
  async function assigned(team: Team) {
    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Report", assigneeId: team.internId },
    });
    const id = ((await res.json()) as { id: string }).id;
    expect(
      (await as(team.internId, `/api/tasks/${id}`, { method: "PATCH", body: { status: "doing" } }))
        .status,
    ).toBe(200);
    return id;
  }
  const submit = (who: string, id: string, body: unknown) =>
    as(who, `/api/tasks/${id}/submit`, { body });
  const filesOf = async (who: string, id: string) =>
    ((await (await as(who, `/api/tasks/${id}`)).json()) as TaskDetail).files;

  it("a file alone is enough to hand in, and the task shows which submission it came with", async () => {
    const team = await makeTeam();
    const id = await assigned(team);
    const file = await uploaded(team.internId, id, { type: "application/pdf", name: "r.pdf" });
    const loose = await uploaded(team.internId, id, { name: "draft.txt" });
    const res = await submit(team.internId, id, { fileIds: [file.id] });
    expect(res.status).toBe(200);
    const [row] = await db().select().from(attachments).where(eq(attachments.id, file.id));
    const files = await filesOf(team.adminId, id);
    expect(files.find((f) => f.id === file.id)?.submissionId).toBe(row?.submissionId);
    expect(row?.submissionId).toBeTruthy();
    expect(files.find((f) => f.id === loose.id)?.submissionId).toBeNull();
  });

  it("refuses someone else's file, another task's file, and a file handed in already", async () => {
    const team = await makeTeam();
    const id = await assigned(team);
    const otherTask = await assigned(team);
    const admins = await uploaded(team.adminId, id);
    const elsewhere = await uploaded(team.internId, otherTask);
    const mine = await uploaded(team.internId, id);
    for (const fileIds of [[admins.id], [elsewhere.id], ["01NOTAFILE000000000000000"]]) {
      const res = await submit(team.internId, id, { fileIds });
      expect(res.status, fileIds[0]).toBe(400);
      expect(await res.json()).toEqual(errorBody("bad_files"));
    }
    expect((await submit(team.internId, id, { fileIds: [mine.id] })).status).toBe(200);
    expect(
      (
        await as(team.adminId, `/api/tasks/${id}/review`, {
          body: { decision: "changes_requested", note: "More" },
        })
      ).status,
    ).toBe(200);
    const again = await submit(team.internId, id, { fileIds: [mine.id] });
    expect(again.status).toBe(400);
  });

  it("refuses the same file twice, and more than ten", async () => {
    const team = await makeTeam();
    const id = await assigned(team);
    const file = await uploaded(team.internId, id);
    expect((await submit(team.internId, id, { fileIds: [file.id, file.id] })).status).toBe(400);
    const many = Array.from({ length: 11 }, (_, i) => `01FILE${String(i).padStart(19, "0")}`);
    expect((await submit(team.internId, id, { fileIds: many })).status).toBe(400);
  });

  it("once handed in, the uploader can't delete it; someone who may edit the task still can", async () => {
    const team = await makeTeam();
    const id = await assigned(team);
    const file = await uploaded(team.internId, id);
    expect((await submit(team.internId, id, { fileIds: [file.id] })).status).toBe(200);
    const remove = (who: string) =>
      as(who, `/api/files/${file.id}`, { method: "DELETE", body: {} });
    expect((await remove(team.internId)).status).toBe(403);
    expect((await remove(team.adminId)).status).toBe(200);
  });
});
