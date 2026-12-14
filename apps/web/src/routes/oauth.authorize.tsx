import {
  CONNECTOR_SCOPE_LABELS,
  consentDecisionResponseSchema,
  consentResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthLayout } from "@/components/AuthLayout";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { meQuery } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 3.01: Claude sends people here to approve the connector. The request travels in the address. Sign-in only
// takes a short same-site path back, so a signed-out visitor's request waits in this tab's sessionStorage.
const STORAGE_KEY = "tishu.connector-request";
const RESUME = "/oauth/authorize?resume=1";

const button =
  "flex min-h-[48px] flex-1 cursor-pointer items-center justify-center rounded-lg px-4 text-[16px] font-semibold disabled:cursor-default disabled:opacity-60";

/** The query Claude sent, or the one saved before sign-in. Empty when there is neither. */
function requestQuery(search: string) {
  const params = new URLSearchParams(search);
  if (params.get("resume") === "1") {
    try {
      return sessionStorage.getItem(STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  }
  params.delete("resume");
  return params.toString();
}

/** The fields the server checks again; the page only passes them on. */
function requestFrom(query: string) {
  const params = new URLSearchParams(query);
  const pick = (key: string) => params.get(key) ?? undefined;
  return {
    response_type: pick("response_type"),
    client_id: pick("client_id"),
    redirect_uri: pick("redirect_uri"),
    code_challenge: pick("code_challenge"),
    code_challenge_method: pick("code_challenge_method"),
    state: pick("state"),
    scope: pick("scope"),
    resource: pick("resource"),
  };
}

function Consent() {
  const { query } = Route.useLoaderData();
  const consent = useQuery({
    queryKey: queryKeys.connectorConsent(query),
    queryFn: () => api.get(consentResponseSchema, `/api/connector/consent?${query}`),
    enabled: query.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      api.post(consentDecisionResponseSchema, "/api/connector/consent", {
        request: requestFrom(query),
        approve,
      }),
    onSuccess: ({ redirect: to }) => {
      try {
        sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // Nothing saved, or storage is off: nothing to clear.
      }
      // Back to the app that asked, which the server checked against what it registered.
      window.location.assign(to);
    },
  });

  if (query.length === 0) {
    return (
      <AuthLayout>
        <h1 className="text-[26px] font-bold tracking-[-0.02em]">Nothing to approve</h1>
        <p className="text-md leading-normal text-muted-foreground">
          This page opens when you connect TishU from Claude. Start again there.
        </p>
      </AuthLayout>
    );
  }

  if (consent.isPending) {
    return (
      <AuthLayout>
        <p className="text-md text-muted-foreground" role="status">
          Checking the request…
        </p>
      </AuthLayout>
    );
  }

  if (consent.isError) {
    return (
      <AuthLayout>
        <h1 className="text-[26px] font-bold tracking-[-0.02em]">This request can’t be used</h1>
        <ErrorNote error={consent.error} fallback="This request can’t be used." />
        <p className="text-md leading-normal text-muted-foreground">
          Nothing was connected. Start connecting again from Claude.
        </p>
      </AuthLayout>
    );
  }

  const { client, team, member, scopes, canApprove } = consent.data;
  const busy = decide.isPending || decide.isSuccess;
  return (
    <AuthLayout>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[26px] leading-tight font-bold tracking-[-0.02em]">
          Connect {client.name} to TishU?
        </h1>
        <p className="text-md leading-normal text-muted-foreground">
          {team} team · signed in as {member}
        </p>
      </div>

      <section
        aria-labelledby="consent-can"
        className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4"
      >
        <h2 id="consent-can" className="text-sm font-semibold text-muted-foreground">
          {client.name} will be able to
        </h2>
        <ul className="flex flex-col gap-2">
          {scopes.map((scope) => (
            <li key={scope} data-testid="consent-scope" className="text-base leading-normal">
              {CONNECTOR_SCOPE_LABELS[scope]}
            </li>
          ))}
        </ul>
        <p className="text-sm leading-normal text-muted-foreground">
          It sees only what you can see. What it changes is saved as you and marked “via Claude”.
          You can turn it off any time in Team.
        </p>
      </section>

      <p className="text-sm leading-normal text-muted-foreground" data-testid="consent-redirect">
        {client.loopback
          ? "After this, you go back to an app on this computer."
          : `After this, you go back to ${client.redirectHost}.`}
      </p>

      {!canApprove && (
        <p role="note" className="rounded-lg bg-warn-soft p-3.5 text-base leading-normal text-warn">
          Only owners and admins can connect Claude to TishU. Ask one of them to connect it.
        </p>
      )}

      {decide.isError && <ErrorNote error={decide.error} fallback="That didn’t work. Try again." />}

      <div className="flex gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => decide.mutate(false)}
          className={cn(button, "border border-border bg-card text-foreground hover:bg-muted")}
        >
          Cancel
        </button>
        {canApprove && (
          <button
            type="button"
            disabled={busy}
            onClick={() => decide.mutate(true)}
            className={cn(button, "bg-button text-button-foreground hover:bg-button-hover")}
          >
            Approve
          </button>
        )}
      </div>
    </AuthLayout>
  );
}

export const Route = createFileRoute("/oauth/authorize")({
  // The raw query, not a parsed one: the server checks every field again.
  loader: async ({ context, location }) => {
    const raw = typeof location.searchStr === "string" ? location.searchStr : "";
    const query = requestQuery(raw);
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) {
      if (query.length > 0) {
        try {
          sessionStorage.setItem(STORAGE_KEY, query);
        } catch {
          // Storage is off: they can start again from Claude after signing in.
        }
      }
      throw redirect({ to: "/signin", search: { returnTo: RESUME }, replace: true });
    }
    return { query };
  },
  component: Consent,
});
