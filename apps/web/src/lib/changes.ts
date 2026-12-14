import { changesResponseSchema, queryKeys } from "@tishu/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { api } from "@/lib/api";

const POLL_MS = 30_000;

/**
 * Asks every 30 seconds whether anything changed for the team, and refetches only if so (tech-plan §9). TanStack Query
 * stops the interval while the tab is hidden and polls again as soon as it's back. A revoked session answers 401, which
 * sends them to /signin through the query cache's error handler.
 */
export function useChangePolling(enabled: boolean) {
  const queryClient = useQueryClient();
  const since = useRef<number | null>(null);

  useQuery({
    queryKey: queryKeys.changes,
    enabled,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const query = since.current === null ? "" : `?since=${since.current}`;
      const result = await api.get(changesResponseSchema, `/api/changes${query}`);
      since.current = result.now;
      if (result.changed) {
        void queryClient.invalidateQueries({
          predicate: (entry) => entry.queryKey[0] !== queryKeys.changes[0],
        });
      }
      return result;
    },
  });
}
