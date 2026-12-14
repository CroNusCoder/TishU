import { expect, type APIRequestContext, test } from "@playwright/test";
import { e2eEmail, signIn } from "./helpers";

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

  // Step 2.06: the app asks for a short-lived link and the file comes from the files hostname. A PDF downloads and
  // leaves the page where it is.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    pdf.getByTestId("file-open").click(),
  ]);
  expect(download.suggestedFilename()).toBe("python-basics-draft.pdf");
  expect(new URL(download.url()).host).toBe("files.localhost:8787");
  await expect(page).toHaveURL(new RegExp(`/tasks/${id}$`));

  // An image opens in a new tab, on the files hostname, with nothing that can run.
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    png.getByTestId("file-open").click(),
  ]);
  const shown = await popup.waitForResponse((res) => res.url().includes("/f/"));
  expect(new URL(shown.url()).host).toBe("files.localhost:8787");
  expect(shown.status()).toBe(200);
  expect(shown.headers()["content-disposition"]).toMatch(/^inline/);
  expect(shown.headers()["content-security-policy"]).toBe("sandbox; default-src 'none'");
  expect(shown.headers()["set-cookie"]).toBeUndefined();
  await popup.close();

  // The API itself only ever gives the link, never the bytes.
  const task = (await (await request.get(`/api/tasks/${id}`)).json()) as {
    files: { id: string; filename: string }[];
  };
  const pngId = task.files.find((file) => file.filename === "flowchart.png")?.id;
  const link = await request.get(`/api/files/${pngId}`);
  expect(link.headers()["content-type"]).toContain("application/json");
  expect(((await link.json()) as { url: string }).url).toContain("http://files.localhost:8787/f/");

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
  await expect(page.getByRole("alert")).toContainText("can't be uploaded");

  await input.setInputFiles({
    name: "huge.zip",
    mimeType: "application/zip",
    buffer: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole("alert")).toContainText("over 25 MB");
  await expect(page.getByTestId("file")).toHaveCount(0);
});

test("someone else can see a file, and only the uploader or someone who may edit the task can delete it", async ({
  browser,
  request,
}) => {
  const options = await request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  const projectId = projects.find((p) => p.name === "Coding Lab")?.id;
  const created = await request.post("/api/members", {
    headers: ORIGIN,
    data: {
      email: e2eEmail(),
      name: `Viewer ${Date.now()}`,
      role: "member",
      projectIds: [projectId],
    },
  });
  const { email } = ((await created.json()) as { member: { email: string } }).member;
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
  await signIn(page, email);
  await page.getByRole("heading", { name: "Due soon" }).waitFor();

  await page.goto(`/tasks/${id}`);
  const row = page.getByTestId("file").filter({ hasText: "admin-notes.txt" });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
  await context.close();
});
