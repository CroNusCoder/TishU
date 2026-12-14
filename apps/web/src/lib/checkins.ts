import { type Checkin, queryKeys, type TodayResponse, todayResponseSchema } from "@tishu/shared";
import { api } from "@/lib/api";

export const todayQuery = {
  queryKey: queryKeys.checkinsToday,
  queryFn: () => api.get(todayResponseSchema, "/api/checkins/today"),
};

/**
 * Who is blocked right now, by name, once each. Someone who may resolve gets the flagged list, which also holds
 * yesterday's; everyone else gets today's feed. Names only those whose projects you can see.
 */
export function blockedPeople(today: TodayResponse) {
  const flagged = today.flagged.length > 0 ? today.flagged : today.feed.filter((c) => c.isBlocked);
  return [...new Set(flagged.map((checkin) => checkin.memberName))];
}

/** "2 of 3 posted · Ananya is blocked", for the card on Home. */
export function checkinSummary(today: TodayResponse) {
  const count = `${today.posted} of ${today.expected} posted`;
  const blocked = blockedPeople(today);
  if (blocked.length === 0) return count;
  const first = blocked[0]?.split(/\s+/)[0] ?? "";
  return blocked.length === 1
    ? `${count} · ${first} is blocked`
    : `${count} · ${blocked.length} people are blocked`;
}

/** What the blocked line says about its flag: still blocked, resolved by someone, or cleared by a later check-in. */
export function blockedState(checkin: Pick<Checkin, "isBlocked" | "resolvedByName">) {
  if (checkin.isBlocked) return { tone: "blocked", note: null } as const;
  if (checkin.resolvedByName) {
    return { tone: "cleared", note: `Resolved by ${checkin.resolvedByName}` } as const;
  }
  return { tone: "cleared", note: "No longer blocked" } as const;
}
