import {
  type Action,
  type Actor,
  ApiError,
  can,
  canCreateSomeTask,
  DEFAULT_TIME_ZONE,
  isManager,
  type MeResponse,
  meResponseSchema,
  queryKeys,
  type Resource,
} from "@tishu/shared";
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

/** The team's timezone: deadlines are typed and shown in it, whatever the device's own zone is. */
export const useTeamTimeZone = () => useMe()?.team.timezone ?? DEFAULT_TIME_ZONE;

/** Owners and admins run the team. The server checks every request; this only shows and hides. */
export const managesTeam = (me: MeResponse | null | undefined): boolean =>
  me !== null && me !== undefined && isManager(me.member.role);

/** The signed-in member as `can()` sees them. The server answers from the same table on every request. */
export const actorOf = (me: MeResponse | null | undefined): Actor | null =>
  me
    ? {
        id: me.member.id,
        role: me.member.role,
        settings: me.actor.settings,
        ownBranchIds: me.actor.ownBranchIds,
      }
    : null;

/** Whether the permission table lets the signed-in member do this. False while signed out or loading. */
export function useCan(action: Action, resource: Resource = {}): boolean {
  const actor = actorOf(useMe());
  return actor !== null && can(actor, action, resource);
}

/** Owners and admins manage every project; a lead manages their own branches (step 1.07). */
export const managesSomeProject = (me: MeResponse | null | undefined): boolean =>
  managesTeam(me) || (me?.actor.ownBranchIds.length ?? 0) > 0;

/** Whether the member can create a task anywhere: for themselves, or in a branch they lead. */
export const canCreateAnyTask = (me: MeResponse | null | undefined): boolean => {
  const actor = actorOf(me);
  return actor !== null && canCreateSomeTask(actor);
};
