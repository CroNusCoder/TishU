import {
  type BillingResponse,
  billingLinkResponseSchema,
  billingResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { meQuery, useMe, useTeamTimeZone } from "@/lib/me";

// Step 5.05: no design file. Built from the tokens and the Usage page's cards; screenshots wait for the owner's approval.
// Paying happens on the provider's pages: these buttons only ask the server for the link and go there.

const card = "flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5";
const primary =
  "min-h-11 cursor-pointer rounded-lg bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";
const secondary =
  "min-h-11 cursor-pointer rounded-lg border border-border px-4 text-base font-semibold hover:bg-muted disabled:cursor-default disabled:opacity-60";

function dayName(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(ms);
}

const running = (status: BillingResponse["status"]) =>
  status === "active" || status === "trialing" || status === "past_due";

function StatusLine({ data }: { data: BillingResponse }) {
  const timeZone = useTeamTimeZone();
  if (data.status === "past_due" && data.graceUntil !== null) {
    return (
      <p role="status" className="text-base text-warn">
        Your last payment didn&apos;t go through. Update your payment details by{" "}
        {dayName(data.graceUntil, timeZone)} to keep the Team plan. Nothing is removed either way.
      </p>
    );
  }
  if (data.cancelsAt !== null) {
    return (
      <p className="text-base text-muted-foreground">
        Cancelled. The Team plan runs until {dayName(data.cancelsAt, timeZone)}.
      </p>
    );
  }
  if (running(data.status) && data.renewsAt !== null) {
    return (
      <p className="text-base text-muted-foreground">
        Paid. The next payment is due on {dayName(data.renewsAt, timeZone)}.
      </p>
    );
  }
  if (data.status === "canceled" || data.status === "paused") {
    return (
      <p className="text-base text-muted-foreground">
        Your subscription has ended, so the team has the Free plan&apos;s limits.
      </p>
    );
  }
  return null;
}

/** Sends the owner to a page the server named. The server checked it; the schema checks it is https again. */
function useGoTo(path: string) {
  return useMutation({
    mutationFn: () => api.post(billingLinkResponseSchema, path, {}),
    onSuccess: ({ url }) => window.location.assign(url),
  });
}

export function BillingSection({ paid }: { paid: boolean }) {
  const queryClient = useQueryClient();
  const billing = useQuery({
    queryKey: queryKeys.teamBilling,
    queryFn: () => api.get(billingResponseSchema, "/api/billing"),
    // Back from paying: the plan changes when the provider's webhook arrives, usually within a minute.
    refetchInterval: (query) =>
      paid && query.state.data && !running(query.state.data.status) ? 5000 : false,
  });
  const status = billing.data?.status;
  useEffect(() => {
    if (status && running(status)) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.teamUsage });
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
    }
  }, [status, queryClient]);
  const upgrade = useGoTo("/api/billing/checkout");
  const manage = useGoTo("/api/billing/portal");

  const data = billing.data;
  if (!data) {
    return billing.isError ? (
      <ErrorNote error={billing.error} fallback="Couldn't load billing. Try again." />
    ) : null;
  }
  if (!data.enabled) {
    return (
      <p className="text-sm text-muted-foreground">
        Online payment isn&apos;t set up yet, so plans can&apos;t be bought here.
      </p>
    );
  }
  const waiting = paid && !running(data.status);
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="billing-title">
      <h2 id="billing-title" className="text-sm font-semibold text-muted-foreground">
        Billing{data.mode === "test" ? " (test mode: no real money)" : ""}
      </h2>
      <div className={card}>
        {waiting ? (
          <p role="status" className="text-base">
            Thanks. Your plan changes as soon as the payment is confirmed, usually within a minute.
          </p>
        ) : (
          <StatusLine data={data} />
        )}
        <div className="flex flex-wrap gap-2">
          {data.canUpgrade && !waiting && (
            <button
              type="button"
              className={primary}
              disabled={upgrade.isPending}
              onClick={() => upgrade.mutate()}
            >
              Upgrade to Team
            </button>
          )}
          {data.canManage && (
            <button
              type="button"
              className={secondary}
              disabled={manage.isPending}
              onClick={() => manage.mutate()}
            >
              Payment details and invoices
            </button>
          )}
        </div>
        {(upgrade.isError || manage.isError) && (
          <ErrorNote
            error={upgrade.error ?? manage.error}
            fallback="Couldn't reach the payment service. Nothing was charged."
          />
        )}
        <p className="text-sm text-muted-foreground">
          Paying, invoices and receipts are on Paddle&apos;s pages. TishU never sees your card.
        </p>
      </div>
    </section>
  );
}

/** For owners, on every screen, while a failed payment is being retried. */
export function PastDueBanner() {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const warning = me?.billing ?? null;
  if (!warning) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-warn-soft px-4 py-2"
    >
      <span className="min-w-0 flex-1 text-base">
        Your team&apos;s last payment didn&apos;t go through. Update it by{" "}
        {dayName(warning.graceUntil, timeZone)} to keep the Team plan.
      </span>
      <Link
        to="/admin/usage"
        className="inline-flex min-h-11 items-center text-base font-semibold text-link"
      >
        Update payment
      </Link>
    </div>
  );
}
