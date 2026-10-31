import { ApiError, meResponseSchema, queryKeys } from "@tishu/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** The signed-in member, or `null` when signed out. */
export const meQuery = queryOptions({
  queryKey: queryKeys.me,
  staleTime: 60_000,
  queryFn: async () => {
    try {
      return await api.get(meResponseSchema, "/api/me");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
});

export const useMe = () => useQuery(meQuery).data ?? null;
