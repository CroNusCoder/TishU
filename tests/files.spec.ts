import { expect, type APIRequestContext, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const ORIGIN = { origin: "http://localhost:5173" };

async function newTask(request: APIRequestContext) {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const res = await request.post("/api/tasks", {
    headers: ORIGIN,
    data: {
      projectId: projects.find((p) => p.name === "Coding Lab")?.id,
      title: `Files ${Date.now()}`,
    },
  });
  return ((await res.json()) as { id: string }).id;
}

// A 1×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("attach from the Files block and the paperclip, open, and delete", async ({
  page,
  request,
}) => {
  const id = await newTask(request);
  await page.goto(`/tasks/${id}`);

  await page.getByLabel("Attach a file", { exact: true }).setInputFiles({
    name: "python-basics-draft.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 fake"),
  });
  const pdf = page.getByTestId("file").filter({ hasText: "python-basics-draft.pdf" });
  await expect(pdf).toContainText("PDF");
  await expect(pdf).toContainText("B · You");

  await page.getByLabel("Attach file to this task").setInputFiles({
    name: "flowchart.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  const png = page.getByTestId("file").filter({ hasText: "flowchart.png" });
  await expect(png).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/taskdetail-390-files.png" });

  // Downloads go through the API, and a PDF downloads rather than opening in the page.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    pdf.getByRole("link", { name: /python-basics-draft/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("python-basics-draft.pdf");

  const href = await png.getByRole("link", { name: /flowchart/ }).getAttribute("href");
  const direct = await request.get(href ?? "");
  expect(direct.status()).toBe(200);
  expect(direct.headers()["content-disposition"]).toMatch(/^inline/);

  page.on("dialog", (dialog) => void dialog.accept());
  await pdf.getByRole("button", { name: "Delete python-basics-draft.pdf" }).click();
  await expect(pdf).toHaveCount(0);
  await expect(png).toBeVisible();
});

test("says plainly when a file can't be attached", async ({ page, request }) => {
  const id = await newTask(request);
  await page.goto(`/tasks/${id}`);
  const input = page.getByLabel("Attach a file", { exact: true });

  await input.setInputFiles({
    name: "page.html",
    mimeType: "text/html",
    buffer: Buffer.from("<script>alert(1)</script>"),
  });
  await expect(page.getByRole("alert")).toContainText("isn't allowed");

  await input.setInputFiles({
    name: "huge.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole("alert")).toContainText("over 25 MB");
  await expect(page.getByTestId("file")).toHaveCount(0);
});

test("someone else can open a file, and only the uploader or an admin can delete it", async ({
  browser,
  request,
}) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: { name: `Viewer ${Date.now()}`, role: "intern", projectIds: [projectId] },
  });
  const { code } = (await created.json()) as { code: string };
  const id = await newTask(request);
  const up = await request.post(`/api/tasks/${id}/files`, {
    headers: {
      ...ORIGIN,
      "content-type": "text/plain",
      "x-filename": encodeURIComponent("admin-notes.txt"),
    },
    data: "from the admin",
  });
  expect(up.status()).toBe(201);

  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL: "http://localhost:5173",
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto("/join");
  await page.getByLabel("Team code").fill("KOVAAN-4821");
  await page.getByLabel("Your member code").fill(code);
  await page.getByRole("button", { name: "Join team" }).click();
  await page.getByRole("link", { name: "See my tasks" }).click();
  await page.getByRole("heading", { name: "Due soon" }).waitFor();

  await page.goto(`/tasks/${id}`);
  const row = page.getByTestId("file").filter({ hasText: "admin-notes.txt" });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);
  await context.close();
});
