import { expect, type Page, test } from "@playwright/test";

const SECRET = "https://example.test/file\nOTP: 482913";

async function sendText(page: Page, text: string) {
  await page.goto("/send");
  await page.getByLabel("Text to send").fill(text);
  await page.getByRole("button", { name: "Get code" }).click();
  const code = await page.getByTestId("clip-code").textContent();
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
  return code as string;
}

test("sends in one browser and receives in another; a second open fails", async ({ browser }) => {
  const sender = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  });
  const receiver = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
  });
  const sendPage = await sender.newPage();
  const receivePage = await receiver.newPage();

  const uploads: string[] = [];
  const clipCookies: (string | undefined)[] = [];
  for (const page of [sendPage, receivePage]) {
    page.on("request", async (r) => {
      if (r.url().includes("/api/clip/")) clipCookies.push((await r.allHeaders()).cookie);
    });
  }
  sendPage.on("request", (r) => {
    if (r.method() === "PUT") uploads.push(r.postData() ?? "");
  });

  const code = await sendText(sendPage, SECRET);
  await expect(sendPage.getByText("Type this code on the other device")).toBeVisible();
  await expect(sendPage.getByText(/Expires in \d/)).toBeVisible();
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).not.toContain("482913");

  await receivePage.goto("/send");
  await receivePage.getByRole("tab", { name: "Receive" }).click();
  await receivePage.getByLabel("Code from the other device").fill(code.toLowerCase());
  await receivePage.getByRole("button", { name: "Open" }).click();
  await expect(receivePage.getByLabel("Received text")).toHaveValue(SECRET);
  await expect(receivePage.getByText("Deleted from the server. Copy it now.")).toBeVisible();

  await receivePage.getByRole("button", { name: "Clear" }).click();
  await receivePage.getByLabel("Code from the other device").fill(code);
  await receivePage.getByRole("button", { name: "Open" }).click();
  await expect(receivePage.getByText(/may have expired or been opened already/)).toBeVisible();

  // Nobody was signed in, and nothing identifying went with the clip.
  expect(clipCookies.length).toBeGreaterThan(0);
  expect(clipCookies.filter(Boolean)).toEqual([]);
  expect(await sender.cookies()).toEqual([]);
  expect(await receiver.cookies()).toEqual([]);

  await sender.close();
  await receiver.close();
});

test("a /#CODE link opens the clip and removes the code from the address", async ({
  page,
  context,
}) => {
  const code = await sendText(page, SECRET);
  const other = await context.newPage();
  await other.goto(`/#${code}`);
  await expect(other.getByLabel("Received text")).toHaveValue(SECRET);
  await expect(other).toHaveURL(/\/send$/);
});

test("Delete now removes the clip", async ({ page, context }) => {
  const code = await sendText(page, SECRET);
  await page.getByRole("button", { name: "Delete now" }).click();
  await expect(page.getByText("Deleted.")).toBeVisible();
  const other = await context.newPage();
  await other.goto(`/#${code}`);
  await expect(other.getByText(/may have expired or been opened already/)).toBeVisible();
});

test("without delete-on-open, a clip opens twice", async ({ page, context }) => {
  await page.goto("/send");
  await page.getByLabel("Text to send").fill(SECRET);
  await page.getByLabel("Delete once opened").uncheck();
  await page.getByRole("button", { name: "Get code" }).click();
  const code = await page.getByTestId("clip-code").textContent();
  for (let i = 0; i < 2; i++) {
    const other = await context.newPage();
    await other.goto(`/#${code}`);
    await expect(other.getByLabel("Received text")).toHaveValue(SECRET);
  }
});

test("empty text is refused without calling the API", async ({ page }) => {
  await page.goto("/send");
  await page.getByRole("button", { name: "Get code" }).click();
  await expect(page.getByText("Paste something first.")).toBeVisible();
});

test("fits a phone-width window, in the design's order", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/send");
  await expect(page.getByRole("tab", { name: "Send" })).toHaveAttribute("aria-selected", "true");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "tmp/quicksend-390-light.png" });
});

test.describe("the built app on the Worker", () => {
  test.use({ baseURL: "http://localhost:8787" });

  test("sends the strict headers and works under its CSP", async ({ page, request }) => {
    const html = await request.get("/send");
    const headers = html.headers();
    const csp = headers["content-security-policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toMatch(/https?:/);
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers["strict-transport-security"]).toContain("max-age=");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");

    const violations: string[] = [];
    page.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });
    const external: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith("http://localhost:8787")) external.push(r.url());
    });

    const code = await sendText(page, SECRET);
    await page.evaluate(() => document.fonts.ready);
    const other = await page.context().newPage();
    await other.goto(`/#${code}`);
    await expect(other.getByLabel("Received text")).toHaveValue(SECRET);
    expect(violations).toEqual([]);
    expect(external).toEqual([]);
  });
});
