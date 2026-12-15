import { expect, test } from "@playwright/test";

test("the web dev server reaches the Worker's health API through its proxy", async ({
  request,
}) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, database: "ok", storage: "ok" });
});
