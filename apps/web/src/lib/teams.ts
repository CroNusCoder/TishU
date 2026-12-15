import {
  ApiError,
  createTeamResponseSchema,
  DEFAULT_TIME_ZONE,
  isTimeZone,
  leaveTeamResponseSchema,
  myTeamsResponseSchema,
  okResponseSchema,
  queryKeys,
  type SetupBlock,
  setupChecklistResponseSchema,
  setupStateResponseSchema,
  slugFromName,
  taskPrefixFromSlug,
} from "@tishu/shared";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";

/**
 * `GET /api/setup`: someone Google knows but no team has (step 5.01). `null` when there's no setup grant, which is
 * how a sign-in screen opened later, or in another browser, looks.
 */
export const setupStateQuery = queryOptions({
  queryKey: queryKeys.setupState,
  retry: false,
  queryFn: async () => {
    try {
      return await api.get(setupStateResponseSchema, "/api/setup");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
});

/** The signed-in person's teams, for the switcher. */
export const myTeamsQuery = queryOptions({
  queryKey: queryKeys.myTeams,
  staleTime: 60_000,
  queryFn: () => api.get(myTeamsResponseSchema, "/api/teams"),
});

/** The new-team checklist on Home. Null once dismissed, and for teams made before step 5.01. */
export const setupChecklistQuery = queryOptions({
  queryKey: queryKeys.setupChecklist,
  queryFn: () => api.get(setupChecklistResponseSchema, "/api/teams/checklist"),
});

/** Why someone can't start a team, in plain words. */
export const SETUP_BLOCK_MESSAGES: Record<SetupBlock, string> = {
  waitlist_pending:
    "You’re on the waitlist. You can start a team here once your place is approved.",
  not_on_waitlist:
    "New teams are by invitation for now. Join the waitlist and you can start one once your place is approved.",
  too_many_teams: "You’ve started as many teams as one account can. Ask TishU’s team for more.",
};

/** The device's own zone, when the browser knows it and it's one the server accepts. */
export function deviceTimeZone(read: () => string | undefined = defaultZone): string {
  try {
    const zone = read();
    return zone && isTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

function defaultZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Every zone the browser lists, with the chosen one kept even if the list leaves it out. */
export function timeZoneOptions(current: string): string[] {
  const list =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const zones = list.filter(isTimeZone);
  return zones.includes(current) ? zones : [current, ...zones];
}

/** What the form fills in from the team's name until they change those fields themselves. */
export function suggestFromName(name: string) {
  const slug = slugFromName(name);
  return { slug, taskPrefix: taskPrefixFromSlug(slug) };
}

export type CreateTeamFields = {
  name: string;
  slug: string;
  timezone: string;
  taskPrefix: string;
};

/**
 * Starting a team. From the sign-in screen (`via: "setup"`) the setup grant pays for it and the reply signs this
 * device in; signed in, it moves this device to the new team. Either way the app starts again from the top.
 */
export function useCreateTeam(via: "setup" | "signed_in") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: CreateTeamFields) =>
      api.post(
        createTeamResponseSchema,
        via === "setup" ? "/api/setup/team" : "/api/teams",
        fields,
      ),
    onSuccess: () => restart(queryClient),
  });
}

/** Moves this device to another of their teams. Other devices stay where they are. */
export function useSwitchTeam() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (teamId: string) => api.post(okResponseSchema, "/api/teams/switch", { teamId }),
    onSuccess: () => restart(queryClient),
  });
}

/** Leaves the current team: into the next team they're on, or signed out when there's none. */
export function useLeaveTeam() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api.post(leaveTeamResponseSchema, "/api/teams/leave", {}),
    onSuccess: async ({ next }) => {
      if (next === "team") return restart(queryClient);
      queryClient.clear();
      await navigate({ to: "/signin", replace: true });
    },
  });
}

export function useTransferOwnership() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) =>
      api.post(okResponseSchema, "/api/teams/transfer", { memberId }),
    onSuccess: () => restart(queryClient),
  });
}

export function useDismissChecklist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(okResponseSchema, "/api/teams/checklist/dismiss", {}),
    onSuccess: () => queryClient.setQueryData(queryKeys.setupChecklist, { checklist: null }),
  });
}

/**
 * Everything cached belongs to the team this device was in, so nothing of it may show in the next. A full load is
 * the plain way to be sure: the live connection, push and the service worker's cache all start again too.
 */
function restart(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.clear();
  window.location.assign("/?from=start");
}
