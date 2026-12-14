import { type ChangesResponse, changesResponseSchema, queryKeys } from "@tishu/shared";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";

export const POLL_MS = 30_000;

/**
 * The change poll (step 1.16, tech-plan §9): every 30 seconds while the tab is visible, and as soon as the window is
 * focused again, ask whether anything changed for the team, and refetch the other queries only if so. Everything else
 * leaves focus refetching off (main.tsx), so coming back to the tab costs one cheap request, not one per screen.
 */
export function changePollOptions(
  queryClient: QueryClient,
  get: (path: string) => Promise<ChangesResponse>,
) {
  let since: number | null = null;
  return {
    queryKey: queryKeys.changes,
    refetchInterval: POLL_MS,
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

/** A revoked session answers 401, which sends them to /signin through the query cache's error handler. */
export function useChangePolling(enabled: boolean) {
  const queryClient = useQueryClient();
  const [options] = useState(() =>
    changePollOptions(queryClient, (path) => api.get(changesResponseSchema, path)),
  );
  useQuery({ ...options, enabled });
}
