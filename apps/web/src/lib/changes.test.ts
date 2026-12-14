import { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { changePollOptions, POLL_MS } from "./changes";
import { SAFETY_POLL_MS } from "./live";

function setUp(answers: { changed: boolean; now: number }[], live = { connected: false }) {
  const queryClient = new QueryClient();
  const asked: string[] = [];
  const options = changePollOptions(
    queryClient,
    (path) => {
      asked.push(path);
      const answer = answers.shift();
      if (!answer) throw new Error("No more answers");
      return Promise.resolve(answer);
    },
    () => live.connected,
  );
  // A screen's data and the poll itself, both loaded.
  queryClient.setQueryData(["tasks", "mine"], []);
  queryClient.setQueryData(queryKeys.changes, { changed: false, now: 0 });
  const stale = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated ?? false;
  const run = () => options.queryFn();
  return { options, asked, stale, run };
}

describe("the change poll", () => {
  it("polls every 30 seconds while visible, and again whenever the window is focused", () => {
    const { options } = setUp([]);
    expect(options.refetchInterval()).toBe(POLL_MS);
    expect(POLL_MS).toBe(30_000);
    expect(options.refetchIntervalInBackground).toBe(false);
    expect(options.refetchOnWindowFocus).toBe("always");
  });

  it("asks since the server's last answer, and refetches screens only when something changed", async () => {
    const { asked, stale, run } = setUp([
      { changed: false, now: 1000 },
      { changed: false, now: 2000 },
      { changed: true, now: 3000 },
    ]);
    await run();
    expect(asked).toEqual(["/api/changes"]);
    expect(stale(["tasks", "mine"])).toBe(false);

    await run();
    expect(asked[1]).toBe("/api/changes?since=1000");
    expect(stale(["tasks", "mine"])).toBe(false);

    await run();
    expect(asked[2]).toBe("/api/changes?since=2000");
    expect(stale(["tasks", "mine"])).toBe(true);
    // Not the poll itself, which would only ask again.
    expect(stale(queryKeys.changes)).toBe(false);
  });

  it("slows to every 5 minutes while the live socket is up, and speeds up again when it drops", () => {
    const live = { connected: true };
    const { options } = setUp([], live);
    expect(options.refetchInterval()).toBe(SAFETY_POLL_MS);
    expect(SAFETY_POLL_MS).toBe(300_000);
    live.connected = false;
    expect(options.refetchInterval()).toBe(POLL_MS);
  });
});
