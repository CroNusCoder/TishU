import {
  type ConnectedApp,
  connectedAppsResponseSchema,
  formatZonedDateTime,
  okResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { useMe, useTeamTimeZone } from "@/lib/me";

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";

function used(app: ConnectedApp, timeZone: string) {
  return app.lastUsedAt === null
    ? "Not used yet"
    : `Last used ${formatZonedDateTime(app.lastUsedAt, timeZone)}`;
}

/** Step 3.01: Team → Connected apps. Owners and admins see every approval in the team and can end any of them. */
export function ConnectedApps() {
  const queryClient = useQueryClient();
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const apps = useQuery({
    queryKey: queryKeys.connectedApps,
    queryFn: () => api.get(connectedAppsResponseSchema, "/api/connector/apps"),
  });
  const revoke = useMutation({
    mutationFn: (app: ConnectedApp) =>
      api.post(okResponseSchema, `/api/connector/apps/${app.id}/revoke`, {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.connectedApps }),
  });
  const list = apps.data?.apps ?? [];

  return (
    <section className="flex max-w-md flex-col gap-2.5" aria-labelledby="connected-apps">
      <h2 id="connected-apps" className={sectionTitle}>
        Connected apps
      </h2>
      <div className={card}>
        {apps.isPending && <ListSkeleton className="p-3.5" />}
        {list.map((app, index) => (
          <div
            key={app.id}
            data-testid="connected-app"
            className={`flex items-center gap-3 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="text-md font-semibold">{app.clientName}</div>
              <div className="text-xs text-muted-foreground">
                {app.memberId === me?.member.id ? "You" : app.memberName} ·{" "}
                {app.scopes.includes("write") ? "Read and change" : "Read only"} ·{" "}
                {used(app, timeZone)}
              </div>
            </div>
            <button
              type="button"
              disabled={revoke.isPending}
              onClick={() => {
                const sure = window.confirm(
                  `Disconnect ${app.clientName}? It stops working at once. Connecting again needs a new approval.`,
                );
                if (sure) revoke.mutate(app);
              }}
              aria-label={`Disconnect ${app.clientName} for ${app.memberName}`}
              className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-2.5 text-sm font-semibold text-danger disabled:opacity-50"
            >
              Disconnect
            </button>
          </div>
        ))}
        <div
          className={`flex flex-col gap-3 p-3.5 ${list.length > 0 ? "border-t border-muted" : ""}`}
        >
          <p className="text-sm leading-normal text-muted-foreground">
            {list.length === 0 && !apps.isPending
              ? "Nothing is connected. To use TishU from Claude, add it as a connector in Claude. "
              : ""}
            Owners and admins can connect Claude. What it does is saved as them and marked “via
            Claude”.
          </p>
          {(apps.isError || revoke.isError) && (
            <ErrorNote
              error={apps.error ?? revoke.error}
              fallback="That didn't work. Check your connection and try again."
            />
          )}
        </div>
      </div>
    </section>
  );
}
