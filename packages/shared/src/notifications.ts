import { z } from "zod";

export const NOTIFICATION_KINDS = [
  "assigned",
  "deadline",
  "mention",
  "comment",
  "started",
  "done",
  "submitted",
  "reviewed",
  "blocked",
  "joined",
  "due_soon",
  "missed",
  "code_unused",
  "nudge",
  "summary",
  "invite_waiting",
] as const;
export const notificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/** Which kinds the Deadlines filter shows. Everything else is an Update. */
export const DEADLINE_KINDS: readonly NotificationKind[] = [
  "deadline",
  "due_soon",
  "missed",
  "nudge",
  "summary",
];

export const notificationFilterSchema = z.enum(["all", "deadlines", "updates"]);
export type NotificationFilter = z.infer<typeof notificationFilterSchema>;

export const listNotificationsQuerySchema = z
  .object({ filter: notificationFilterSchema.default("all") })
  .strict();

export const notificationSchema = z.object({
  id: z.string(),
  kind: notificationKindSchema,
  title: z.string(),
  body: z.string().nullable(),
  link: z.string().nullable(),
  readAt: z.number().nullable(),
  createdAt: z.number(),
});
export type NotificationItem = z.infer<typeof notificationSchema>;

export const listNotificationsResponseSchema = z.object({
  unread: z.number(),
  groups: z.array(z.object({ label: z.string(), items: z.array(notificationSchema) })),
});
export type ListNotificationsResponse = z.infer<typeof listNotificationsResponseSchema>;

export const unreadResponseSchema = z.object({ unread: z.number() });
export type UnreadResponse = z.infer<typeof unreadResponseSchema>;
