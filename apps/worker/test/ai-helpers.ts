import { eq } from "drizzle-orm";
import { vi } from "vitest";
import type { AiCaller } from "../src/ai/client";
import { teams } from "../src/db/schema";
import { db, makeTeam } from "./helpers";

// Steps 4.01 onward: the AI API in tests is a stand-in. Every request to it is answered by a mocked fetch with a
// recorded answer, so no test reaches Anthropic or spends anything.

export type Reply = { status?: number; body?: unknown; delayMs?: number };

export function answer(
  json: unknown,
  { stop = "end_turn", input = 1000, output = 200 } = {},
): Reply {
  return {
    body: {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      stop_reason: stop,
      content: [
        { type: "thinking", thinking: "" },
        { type: "text", text: typeof json === "string" ? json : JSON.stringify(json) },
      ],
      usage: { input_tokens: input, output_tokens: output },
    },
  };
}

/** Answers calls to the stand-in API in order and records what was sent. */
export function mockApi(...replies: Reply[]) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const real = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://anthropic.test/")) return real(input, init);
    sent.push({
      url,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const reply = replies.shift() ?? { status: 500, body: { type: "error" } };
    if (reply.delayMs) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, reply.delayMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        });
      });
    }
    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
  });
  return { sent, spy };
}

export async function callerFor(teamId: string, memberId: string): Promise<AiCaller> {
  const [team] = await db().select().from(teams).where(eq(teams.id, teamId));
  if (!team) throw new Error("no team");
  return { memberId, team };
}

export async function aiTeam(name: string, enabled = true) {
  const t = await makeTeam(name);
  await db().update(teams).set({ aiEnabled: enabled }).where(eq(teams.id, t.teamId));
  return t;
}
