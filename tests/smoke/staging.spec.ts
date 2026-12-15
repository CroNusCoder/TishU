import { expect, test } from "@playwright/test";

test("the API answers", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, database: "ok", storage: "ok" });
});

test("Quick Send works once and only once", async ({ page, context }) => {
  await page.goto("/send");
  await page.getByLabel("Text to send").fill("TishU smoke test");
  await page.getByLabel("Expires").selectOption("300");
  await page.getByRole("button", { name: "Get code" }).click();
  const code = await page.getByTestId("clip-code").textContent();

  const receiver = await context.newPage();
  await receiver.goto(`/#${code}`);
  await expect(receiver.getByLabel("Received text")).toHaveValue("TishU smoke test");

  const again = await context.newPage();
  await again.goto(`/#${code}`);
  await expect(again.getByText(/may have expired or been opened already/)).toBeVisible();
});
