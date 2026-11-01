import { queryKeys, unreadResponseSchema } from "@tishu/shared";
import { api } from "@/lib/api";

export const unreadQuery = {
  queryKey: queryKeys.unread,
  queryFn: () => api.get(unreadResponseSchema, "/api/notifications/unread"),
};
