import { MAX_AI_SOURCE } from "@tishu/shared";
import { count, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOldAiAnswers } from "../src/cron";
import { fitSource, protect, restore, taskSource } from "../src/ai/rewrite";
import { aiCache, aiUsage, members, teams } from "../src/db/schema";
import { aiTeam, answer, mockApi } from "./ai-helpers";
import { as, db, errorBody } from "./helpers";

// Step 4.03: "Explain simply" and "Translate". The model's answers are recorded; the tests check what TishU keeps
// unchanged, when it serves the cache, and who may ask.

afterEach(() => vi.restoreAllMocks());

const CODE = "```bash\npnpm --filter worker test -- --run\n```";
const DETAILS = [
  "Run the worker tests before you push.",
  "",
  CODE,
  "",
  "Then open `apps/worker/src/index.ts` and read KOV-42 at https://example.com/docs/setup?x=1.",
].join("\n");

describe("what never changes", () => {
  it("code, commands, links, file names and task keys become markers and come back byte for byte", () => {
    const { text, pieces } = protect(DETAILS);
    expect(text).not.toContain("pnpm");
    expect(text).not.toContain("https://");
    expect(text).not.toContain("KOV-42");
    expect(pieces).toEqual([
      CODE,
      "`apps/worker/src/index.ts`",
      "https://example.com/docs/setup?x=1",
      "KOV-42",
    ]);
    expect(restore(text, pieces, true)).toBe(DETAILS);
  });

  it("file names outside code are kept too, and markers already in the text are not mistaken for ours", () => {
    const { text, pieces } = protect("Edit README.md and keep ⟦K0⟧ as it is.");
    expect(pieces).toEqual(["⟦K0⟧", "README.md"]);
    expect(restore(text, pieces, true)).toBe("Edit README.md and keep ⟦K0⟧ as it is.");
  });

  it("a translation must keep every marker once; an explanation may skip or repeat but never invent", () => {
    const pieces = ["`a`", "`b`"];
    expect(restore("x ⟦K0⟧ y", pieces, true)).toBeNull();
    expect(restore("⟦K0⟧ ⟦K0⟧ ⟦K1⟧", pieces, true)).toBeNull();
    expect(restore("⟦K0⟧ ⟦K0⟧", pieces, false)).toBe("`a` `a`");
    expect(restore("⟦K0⟧ ⟦K7⟧", pieces, false)).toBeNull();
  });

  it("a long source is cut at a paragraph and says so", () => {
    const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} `.repeat(10)).join("\n\n");
    const fit = fitSource(long);
    expect(fit.cut).toBe(true);
    expect(fit.text.length).toBeLessThanOrEqual(MAX_AI_SOURCE);
    expect(fit.text.endsWith(" ")).toBe(true);
    expect(fitSource("short").cut).toBe(false);
  });

  it("a task reads as one document with its done example and checklist", () => {
    expect(
      taskSource({ title: "T", details: "D", doneExample: "E", checklist: ["one", "two"] }),
    ).toBe("# T\n\nD\n\n## What done looks like\n\nE\n\n## Checklist\n\n- one\n- two");
  });
});

async function setup(name: string, enabled = true) {
  const t = await aiTeam(name, enabled);
  const res = await as(t.adminId, "/api/tasks", {
    body: {
      projectId: t.projectA,
      title: "Run the tests",
      details: DETAILS,
      checklist: ["Tests pass"],
    },
  });
  const task = (await res.json()) as { id: string };
  const guide = (await (
    await as(t.adminId, "/api/guides", {
      body: { projectId: t.projectA, title: "Setup", body: "Install with `pnpm i` first." },
    })
  ).json()) as { id: string };
  return { ...t, taskId: task.id, guideId: guide.id };
}

const usageRows = async (teamId: string) =>
  (await db().select({ n: count() }).from(aiUsage).where(eq(aiUsage.teamId, teamId)))[0]?.n;

describe("POST /api/ai/explain and /api/ai/translate", () => {
  it("translates a task with the code untouched, then serves the same answer from the cache for free", async () => {
    const t = await setup("Translate team");
    const { sent, spy } = mockApi(answer({ markdown: "अनुवाद ⟦K0⟧ ⟦K1⟧ ⟦K2⟧ ⟦K3⟧" }));
    const first = await as(t.internId, "/api/ai/translate", {
      body: { target: { kind: "task", id: t.taskId }, language: "hi" },
    });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { markdown: string; cached: boolean; cut: boolean };
    expect(body).toMatchObject({ language: "hi", cached: false, cut: false });
    expect(body.markdown).toContain(CODE);
    expect(body.markdown).toContain("https://example.com/docs/setup?x=1");
    // What the model saw had no code, link or key in it.
    const seen = JSON.stringify(sent[0]?.body);
    expect(seen).not.toContain("pnpm --filter");
    expect(seen).not.toContain("example.com");
    expect(seen).toContain("Hindi");

    const again = await as(t.adminId, "/api/ai/translate", {
      body: { target: { kind: "task", id: t.taskId }, language: "hi" },
    });
    expect(await again.json()).toMatchObject({ markdown: body.markdown, cached: true });
    expect(spy.mock.calls.filter(([u]) => String(u).includes("anthropic.test"))).toHaveLength(1);
    expect(await usageRows(t.teamId)).toBe(1);
  });

  it("asks again once the task changes", async () => {
    const t = await setup("Explain edits");
    const { sent } = mockApi(
      answer({ markdown: "1. Run ⟦K0⟧" }),
      answer({ markdown: "1. Run it again ⟦K0⟧" }),
    );
    const ask = () =>
      as(t.internId, "/api/ai/explain", { body: { target: { kind: "task", id: t.taskId } } });
    expect(await (await ask()).json()).toMatchObject({ markdown: `1. Run ${CODE}`, cached: false });
    await as(t.adminId, `/api/tasks/${t.taskId}`, {
      method: "PATCH",
      body: { title: "Run all the tests" },
    });
    expect(await (await ask()).json()).toMatchObject({ cached: false });
    expect(sent).toHaveLength(2);
  });

  it("explains a guide the person can read", async () => {
    const t = await setup("Explain guide");
    const { sent } = mockApi(answer({ markdown: "First install: ⟦K0⟧" }));
    const res = await as(t.internId, "/api/ai/explain", {
      body: { target: { kind: "guide", id: t.guideId } },
    });
    expect(await res.json()).toMatchObject({ markdown: "First install: `pnpm i`", language: null });
    expect(sent).toHaveLength(1);
  });

  it("a translation that drops or invents a marker is thrown away, and nothing is cached", async () => {
    const t = await setup("Lost marker");
    mockApi(answer({ markdown: "अनुवाद ⟦K0⟧" }), answer({ markdown: "Steps ⟦K9⟧" }));
    const translate = await as(t.internId, "/api/ai/translate", {
      body: { target: { kind: "task", id: t.taskId }, language: "hi" },
    });
    expect(translate.status).toBe(503);
    const explain = await as(t.internId, "/api/ai/explain", {
      body: { target: { kind: "task", id: t.taskId } },
    });
    expect(explain.status).toBe(503);
    const cached = await db().select().from(aiCache).where(eq(aiCache.teamId, t.teamId));
    expect(cached).toHaveLength(0);
  });

  it("only languages the team offers, only things the person can see, never another team's", async () => {
    const t = await setup("Rewrite access");
    const other = await setup("Rewrite other");
    const { sent } = mockApi();
    const notOffered = await as(t.internId, "/api/ai/translate", {
      body: { target: { kind: "task", id: t.taskId }, language: "fr" },
    });
    expect(notOffered.status).toBe(400);
    expect(await notOffered.json()).toEqual(errorBody("language_not_offered"));
    // Project B is not the intern's.
    const hidden = (await (
      await as(t.adminId, "/api/tasks", { body: { projectId: t.projectB, title: "Hidden" } })
    ).json()) as { id: string };
    for (const target of [
      { kind: "task", id: hidden.id },
      { kind: "task", id: other.taskId },
      { kind: "guide", id: other.guideId },
    ]) {
      const res = await as(t.internId, "/api/ai/explain", { body: { target } });
      expect(res.status).toBe(404);
    }
    const guest = await t.addMember("Guest", "guest");
    const asGuest = await as(guest, "/api/ai/explain", {
      body: { target: { kind: "task", id: t.taskId } },
    });
    expect(asGuest.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("a team with AI off gets 503 even for an answer already cached", async () => {
    const t = await setup("Rewrite off");
    mockApi(answer({ markdown: "Steps" }));
    const ask = () =>
      as(t.internId, "/api/ai/explain", { body: { target: { kind: "task", id: t.taskId } } });
    expect((await ask()).status).toBe(200);
    await db().update(teams).set({ aiEnabled: false }).where(eq(teams.id, t.teamId));
    const off = await ask();
    expect(off.status).toBe(503);
  });

  it("the cache is cleared after 180 days", async () => {
    const t = await setup("Cache age");
    mockApi(answer({ markdown: "Steps" }));
    await as(t.internId, "/api/ai/explain", { body: { target: { kind: "task", id: t.taskId } } });
    const rows = await db().select().from(aiCache).where(eq(aiCache.teamId, t.teamId));
    expect(rows).toHaveLength(1);
    await db()
      .update(aiCache)
      .set({ createdAt: Date.now() - 181 * 86_400_000 })
      .where(eq(aiCache.teamId, t.teamId));
    await clearOldAiAnswers(db(), Date.now());
    expect(await db().select().from(aiCache).where(eq(aiCache.teamId, t.teamId))).toHaveLength(0);
  });
});

describe("languages", () => {
  it("the team offers English and Hindi until the owner changes it", async () => {
    const t = await aiTeam("Languages");
    const status = (await (await as(t.internId, "/api/ai/status")).json()) as {
      languages: string[];
    };
    expect(status.languages).toEqual(["en", "hi"]);
    const write = (who: string, languages: unknown) =>
      as(who, "/api/ai", { method: "PATCH", body: { languages } });
    expect((await write(t.adminId, [])).status).toBe(400);
    expect((await write(t.adminId, ["en", "en"])).status).toBe(400);
    expect((await write(t.adminId, ["xx"])).status).toBe(400);
    expect((await write(t.memberId, ["en", "ta"])).status).toBe(404);
    expect((await write(t.adminId, ["en", "ta"])).status).toBe(200);
    const after = (await (await as(t.adminId, "/api/ai")).json()) as { languages: string[] };
    expect(after.languages).toEqual(["en", "ta"]);
  });

  it("a member picks a reading language the team offers; it lapses if the team drops it", async () => {
    const t = await aiTeam("Preferred");
    const set = (preferredLanguage: unknown) =>
      as(t.internId, "/api/me/preferences", { method: "PATCH", body: { preferredLanguage } });
    expect((await set("ta")).status).toBe(400);
    expect((await set("hi")).status).toBe(200);
    const me = async () =>
      ((await (await as(t.internId, "/api/me")).json()) as { preferences: Record<string, unknown> })
        .preferences.preferredLanguage;
    expect(await me()).toBe("hi");
    await db()
      .update(teams)
      .set({ aiLanguages: ["en"] })
      .where(eq(teams.id, t.teamId));
    expect(await me()).toBeNull();
    const [row] = await db().select().from(members).where(eq(members.id, t.internId));
    expect(row?.preferredLanguage).toBe("hi");
    expect((await set(null)).status).toBe(200);
  });
});
