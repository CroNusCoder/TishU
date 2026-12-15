import { type ChangesResponse, changesResponseSchema, queryKeys } from "@tishu/shared";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { type LiveSocket, liveUrl, SAFETY_POLL_MS, startLive } from "@/lib/live";

export const POLL_MS = 30_000;

/**
 * The change poll (step 1.16, tech-plan §9): every 30 seconds while the tab is visible, and as soon as the window is
 * focused again, ask whether anything changed for the team, and refetch the other queries only if so. Everything else
 * leaves focus refetching off (main.tsx), so coming back to the tab costs one cheap request, not one per screen.
 * Step 3.08: while the live socket is up, changes arrive as they happen and this only runs every 5 minutes, for the
 * few changes nothing announces.
 */
export function changePollOptions(
  queryClient: QueryClient,
  get: (path: string) => Promise<ChangesResponse>,
  isLive: () => boolean = () => false,
) {
  let since: number | null = null;
  return {
    queryKey: queryKeys.changes,
    refetchInterval: () => (isLive() ? SAFETY_POLL_MS : POLL_MS),
    // TanStack Query stops the interval while the tab is hidden and polls again when it's back.
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always" as const,
    queryFn: async () => {
      const result = await get(`/api/changes${since === null ? "" : `?since=${since}`}`);
      since = result.now;
      if (result.changed) {
        await queryClient.invalidateQueries({
          predicate: (entry) => entry.queryKey[0] !== queryKeys.changes[0],
        });
      }
      return result;
    },
  };
}

/**
 * A revoked session answers 401, which sends them to /signin through the query cache's error handler. With the live
 * socket (step 3.08), a change shows up in a second or so instead of up to 30.
 */
export function useChangePolling(enabled: boolean) {
  const queryClient = useQueryClient();
  const [live] = useState(() => ({ connected: false }));
  const [options] = useState(() =>
    changePollOptions(
      queryClient,
      (path) => api.get(changesResponseSchema, path),
      () => live.connected,
    ),
  );
  useQuery({ ...options, enabled });

  useEffect(() => {
    if (!enabled || typeof WebSocket === "undefined") return;
    const poll = () => void queryClient.refetchQueries({ queryKey: queryKeys.changes });
    const connection = startLive({
      open: () => new WebSocket(liveUrl(window.location)) as unknown as LiveSocket,
      onChange: poll,
      // Up: the poll slows to every 5 minutes. Down: it checks now, for anything missed, and every 30 seconds after.
      onStateChange: (connected) => {
        live.connected = connected;
        poll();
      },
    });
    const wake = () => {
      if (document.visibilityState === "visible") connection.wake();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      connection.stop();
      live.connected = false;
    };
  }, [enabled, live, queryClient]);
}
