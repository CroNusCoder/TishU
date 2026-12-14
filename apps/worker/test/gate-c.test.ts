import type { PromptDetail } from "@tishu/shared";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { route } from "../src/index";
import { meter } from "./meter";
import { as, makeTeam } from "./helpers";

// Gate C fixes (docs/security-gate-c.md): checks that were written inline now go through can(), and the public
// portfolio lookup shares the public rate limit.

async function addPrompt(who: string, title = "Gate prompt") {
  const res = await as(who, "/api/prompts", { body: { title, body: "Write {count} words" } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe("guests and the team library", () => {
  it("a guest's prompt list is empty, a member's is not", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    await addPrompt(team.adminId);

    const forGuest = await as(guest, "/api/prompts");
    expect(forGuest.status).toBe(200);
    expect(((await forGuest.json()) as { prompts: PromptDetail[] }).prompts).toEqual([]);

    const forIntern = await as(team.internId, "/api/prompts");
    const { prompts } = (await forIntern.json()) as { prompts: PromptDetail[] };
    expect(prompts.map((p) => p.title)).toEqual(["Gate prompt"]);
  });

  it("a guest can't open, fill in or change a prompt, which reads as not found", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    const id = await addPrompt(team.adminId);

    expect((await as(guest, `/api/prompts/${id}`)).status).toBe(404);
    expect(
      (await as(guest, `/api/prompts/${id}/answers`, { method: "PUT", body: { values: {} } }))
        .status,
    ).toBe(404);
    expect(
      (await as(guest, `/api/prompts/${id}`, { method: "PATCH", body: { body: "x" } })).status,
    ).toBe(404);
    expect((await as(guest, "/api/prompts", { body: { title: "Mine", body: "x" } })).status).toBe(
      404,
    );
  });
});

describe("the portfolio lookup", () => {
  it("past the public limit, a portfolio page is marked noindex without reading the database", async () => {
    const assets = { fetch: async () => new Response("<html></html>", { status: 200 }) };
    const refused = { limit: async () => ({ success: false }) };
    const { database, totals } = meter(env.DB);
    const res = await route(
      new Request("https://tishu.test/p/someone", {
        headers: { "cf-connecting-ip": "203.0.113.9" },
      }),
      { ...env, ASSETS: assets, PUBLIC_LIMIT: refused, DB: database } as unknown as typeof env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(totals.statements).toBe(0);
  });
});
