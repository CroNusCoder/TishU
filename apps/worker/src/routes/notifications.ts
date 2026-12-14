import {
  addDays,
  DEADLINE_KINDS,
  idSchema,
  listNotificationsQuerySchema,
  type ListNotificationsResponse,
  type NotificationItem,
  type UnreadResponse,
  zonedDay,
} from "@tishu/shared";
import { and, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { type Db, getDb } from "../db/client";
import { notifications as notificationsTable } from "../db/schema";
import { parseQuery } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

const MAX_SHOWN = 100;

function countUnread(db: Db, { member, team }: AuthContext) {
  return db
    .select({ count: sql<number>`COUNT(*)` })
    .from(notificationsTable)
    .where(
      and(
        eq(notificationsTable.memberId, member.id),
        eq(notificationsTable.teamId, team.id),
        isNull(notificationsTable.readAt),
      ),
    );
}

/** Today, Yesterday and Earlier, by the team's own calendar (step 1.17: grouped by team day). */
function groupByDay(items: NotificationItem[], now: number, timeZone: string) {
  const today = zonedDay(now, timeZone);
  const yesterday = addDays(today, -1);
  const groups: ListNotificationsResponse["groups"] = [];
  for (const item of items) {
    const day = zonedDay(item.createdAt, timeZone);
    const label = day === today ? "Today" : day === yesterday ? "Yesterday" : "Earlier";
    const group = groups.find((g) => g.label === label);
    if (group) group.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

export const notifications = new Hono<AppEnv>();

notifications.get("/", async (c) => {
  const auth = c.var.auth;
  const { filter } = parseQuery(c, listNotificationsQuerySchema);
  const db = getDb(c.env);
  const kinds = [...DEADLINE_KINDS];

  const [rows, [unread]] = await Promise.all([
    db
      .select({
        id: notificationsTable.id,
        kind: notificationsTable.kind,
        title: notificationsTable.title,
        body: notificationsTable.body,
        link: notificationsTable.link,
        readAt: notificationsTable.readAt,
        createdAt: notificationsTable.createdAt,
      })
      .from(notificationsTable)
      .where(
        and(
          eq(notificationsTable.memberId, auth.member.id),
          eq(notificationsTable.teamId, auth.team.id),
          filter === "deadlines" ? inArray(notificationsTable.kind, kinds) : undefined,
          filter === "updates" ? notInArray(notificationsTable.kind, kinds) : undefined,
        ),
      )
      .orderBy(desc(notificationsTable.id))
      .limit(MAX_SHOWN),
    countUnread(db, auth),
  ]);

  return c.json<ListNotificationsResponse>({
    unread: unread?.count ?? 0,
    groups: groupByDay(rows as NotificationItem[], Date.now(), auth.team.timezone),
  });
});

notifications.get("/unread", async (c) => {
  const [unread] = await countUnread(getDb(c.env), c.var.auth);
  return c.json<UnreadResponse>({ unread: unread?.count ?? 0 });
});

// Reading your own inbox changes nothing for anyone else, so these don't touch `changed_at`.

notifications.post("/read-all", async (c) => {
  const { member, team } = c.var.auth;
  await getDb(c.env)
    .update(notificationsTable)
    .set({ readAt: Date.now() })
    .where(
      and(
        eq(notificationsTable.memberId, member.id),
        eq(notificationsTable.teamId, team.id),
        isNull(notificationsTable.readAt),
      ),
    );
  return c.json({ ok: true });
});

notifications.post("/:id/read", async (c) => {
  const { member, team } = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  // Someone else's notification, or no such notification, changes nothing and looks the same.
  if (id.success) {
    await getDb(c.env)
      .update(notificationsTable)
      .set({ readAt: Date.now() })
      .where(
        and(
          eq(notificationsTable.id, id.data),
          eq(notificationsTable.memberId, member.id),
          eq(notificationsTable.teamId, team.id),
          isNull(notificationsTable.readAt),
        ),
      );
  }
  return c.json({ ok: true });
});
