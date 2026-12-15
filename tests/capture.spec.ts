import { expect, type Locator, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

const ORIGIN = { origin: "http://localhost:5173" };

// A 1×1 PNG.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** Pastes a screenshot into the element, the way the clipboard hands one over: a file called image.png. */
async function pasteScreenshot(target: Locator) {
  await target.evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, PNG_BASE64);
}

async function codingLab(page: Page) {
  const options = await page.request.get("/api/members/options");
  const { projects } = (await options.json()) as { projects: { id: string; name: string }[] };
  return projects.find((p) => p.name === "Coding Lab")?.id ?? "";
}

test.describe("quick capture", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("C opens the box anywhere, a pasted screenshot attaches, and the draft becomes a task with it", async ({
    page,
  }) => {
    const title = `Signup breaks on Safari ${Date.now()}`;
    await page.goto("/tasks");
    await page.getByRole("heading", { name: "Tasks" }).first().waitFor();

    await page.keyboard.press("c");
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(dialog).toBeVisible();
    const box = dialog.getByLabel("Capture", { exact: true });
    await expect(box).toBeFocused();
    await box.fill(title);
    await pasteScreenshot(box);
    // The picture attaches; its name never lands in the text.
    await expect(dialog.getByRole("list", { name: "Pictures to attach" })).toContainText(
      /Screenshot .+\.png/,
    );
    await expect(box).toHaveValue(title);
    await box.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Saved to Captured")).toBeVisible();

    // Typing in a text box never opens it.
    await page.goto("/search");
    await page.getByRole("searchbox").first().pressSequentially("c");
    await expect(page.getByRole("dialog", { name: "Quick capture" })).toBeHidden();

    await page.goto("/");
    const draft = page.getByTestId("captured").filter({ hasText: title });
    await expect(draft).toContainText("1 picture");
    await draft.getByRole("link", { name: `Make a task: ${title}` }).click();

    await expect(page.getByLabel("Task", { exact: true })).toHaveValue(title);
    await expect(page.getByText("Its picture moves to this task")).toBeVisible();
    // The select's name includes the project it shows, so it matches on the start of its label.
    await page.getByRole("combobox", { name: /^Project/ }).selectOption({ label: "Coding Lab" });
    await page.getByRole("button", { name: "Assign task" }).click();

    await page.waitForURL(/\/tasks\/[0-9A-Z]{26}$/);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByTestId("file").filter({ hasText: /Screenshot .+\.png/ })).toBeVisible();

    await page.goto("/");
    await page.getByRole("heading", { name: "Due soon" }).waitFor();
    await expect(page.getByTestId("captured").filter({ hasText: title })).toHaveCount(0);
  });

  test("another member never sees your drafts", async ({ page, browser }) => {
    const title = `Private thought ${Date.now()}`;
    const made = await page.request.post("/api/captures", { headers: ORIGIN, data: { title } });
    expect(made.status()).toBe(201);
    const { id } = (await made.json()) as { id: string };

    // A seeded member, signed in in a browser of their own.
    const other = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      baseURL: "http://localhost:5173",
    });
    const theirPage = await other.newPage();
    await signIn(theirPage, "asha.rao@example.com");
    await theirPage.getByRole("heading", { name: "Due soon" }).waitFor();
    await expect(theirPage.getByText(title)).toHaveCount(0);
    const theirs = await other.request.get("http://localhost:5173/api/captures");
    expect(JSON.stringify(await theirs.json())).not.toContain(title);
    const edit = await other.request.patch(`http://localhost:5173/api/captures/${id}`, {
      headers: ORIGIN,
      data: { title: "mine" },
    });
    expect(edit.status()).toBe(404);
    await other.close();

    const gone = await page.request.delete(`/api/captures/${id}`, { headers: ORIGIN });
    expect(gone.ok()).toBe(true);
  });

  test("a screenshot pasted into a comment attaches to the task", async ({ page }) => {
    const res = await page.request.post("/api/tasks", {
      headers: ORIGIN,
      data: { projectId: await codingLab(page), title: `Paste ${Date.now()}` },
    });
    const { id } = (await res.json()) as { id: string };
    await page.goto(`/tasks/${id}`);
    const comment = page.getByLabel("Write a comment");
    await comment.click();
    await pasteScreenshot(comment);
    await expect(page.getByTestId("file").filter({ hasText: /Screenshot .+\.png/ })).toBeVisible();
    await expect(comment).toHaveValue("");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("+ in the tab bar opens the capture box", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Quick capture" }).click();
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    await expect(dialog.getByLabel("Capture", { exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("sharing to the installed app", () => {
  test.use({ baseURL: "http://localhost:8787", viewport: { width: 390, height: 844 } });

  test("the manifest offers TishU as a share target, and a share opens the capture box filled in", async ({
    page,
    context,
  }) => {
    await page.goto("/");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);

    const cdp = await context.newCDPSession(page);
    const { data } = await cdp.send("Page.getAppManifest");
    expect(JSON.parse(data ?? "{}")).toMatchObject({
      share_target: { action: "/capture", method: "POST", enctype: "multipart/form-data" },
    });

    // What Android does when someone shares a page and a picture: a form POST that the service worker answers.
    const landed = await page.evaluate(async (base64) => {
      const form = new FormData();
      form.set("title", "Pricing pages that work");
      form.set("text", "https://example.com/pricing");
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      form.append("files", new File([bytes], "shared.png", { type: "image/png" }));
      const res = await fetch("/capture", { method: "POST", body: form });
      return new URL(res.url).pathname + new URL(res.url).search;
    }, PNG_BASE64);
    expect(landed).toBe("/capture?shared=1");

    await page.goto("/capture?shared=1");
    await expect(page.getByLabel("Capture", { exact: true })).toHaveValue(
      "Pricing pages that work",
    );
    await expect(page.getByLabel("Notes (optional)")).toHaveValue("https://example.com/pricing");
    await expect(page.getByRole("list", { name: "Pictures to attach" })).toContainText(
      "shared.png",
    );
    // Read once, then gone from the cache.
    expect(await page.evaluate(() => caches.has("tishu-share"))).toBe(false);
    await page.getByRole("button", { name: "Cancel" }).click();
  });
});

// No design file for these screens: screenshots at both sizes in both themes for the owner to approve.
test("screenshots of the capture box and the Captured list", async ({ page }) => {
  test.setTimeout(90_000);
  const made = await page.request.post("/api/captures", {
    headers: ORIGIN,
    data: { title: "Ask the printer about the invoice", details: "They said Friday" },
  });
  const { id } = (await made.json()) as { id: string };
  try {
    for (const size of [
      { name: "390", width: 390, height: 844 },
      { name: "1280", width: 1280, height: 860 },
    ]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto("/");
        const list = page.getByRole("heading", { name: /^Captured/ });
        await list.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `tmp/captured-${size.name}-${scheme}.png`, fullPage: true });

        if (size.width < 768) await page.getByRole("button", { name: "Quick capture" }).click();
        else await page.keyboard.press("c");
        const dialog = page.getByRole("dialog", { name: "Quick capture" });
        const box = dialog.getByLabel("Capture", { exact: true });
        await box.fill("Signup form breaks on Safari");
        await pasteScreenshot(box);
        await dialog.getByRole("button", { name: "+ Add notes" }).click();
        await expect(dialog.getByRole("list", { name: "Pictures to attach" })).toBeVisible();
        await page.screenshot({ path: `tmp/capture-box-${size.name}-${scheme}.png` });
        await dialog.getByRole("button", { name: "Cancel" }).click();
      }
    }
  } finally {
    await page.request.delete(`/api/captures/${id}`, { headers: ORIGIN });
  }
});
