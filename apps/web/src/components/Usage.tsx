import {
  formatLimit,
  LIMIT_LABELS,
  PLANS,
  queryKeys,
  type UsageResponse,
  usageResponseSchema,
  type UsageRow,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { BillingSection } from "@/components/Billing";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { useTeamTimeZone } from "@/lib/me";

// Step 5.04: no design file. Built from the tokens and the AI page's cards; screenshots wait for the owner's approval.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";

function dayName(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(ms);
}

function PlanSummary({ data }: { data: UsageResponse }) {
  const timeZone = useTeamTimeZone();
  const name = PLANS[data.plan].label;
  // planUntil is the first moment after the plan, so the last day is the one just before it.
  const lastDay = data.planUntil === null ? null : dayName(data.planUntil - 1, timeZone);
  return (
    <div className={`${card} gap-1.5 p-3.5`}>
      <span className="text-title font-bold tracking-[-0.02em]">{name} plan</span>
      {data.expired ? (
        <p role="status" className="text-base text-warn">
          Your {PLANS[data.stored].label} plan ended{lastDay ? ` on ${lastDay}` : ""}, so the team
          has the {name} plan&apos;s limits. Nothing was removed.
        </p>
      ) : lastDay ? (
        <p className="text-base text-muted-foreground">Runs through {lastDay}.</p>
      ) : null}
    </div>
  );
}

function LimitRow({ row, nextName }: { row: UsageRow; nextName: string | null }) {
  const label = LIMIT_LABELS[row.key];
  const share = row.used === null || row.limit === 0 ? null : Math.min(1, row.used / row.limit);
  const full = row.used !== null && row.used >= row.limit;
  return (
    <li className="flex flex-col gap-2 px-3.5 py-3 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-md font-semibold">{label}</span>
        <span className="text-base text-muted-foreground">
          {row.used === null
            ? `${formatLimit(row.key, row.limit)} back`
            : `${formatLimit(row.key, row.used)} of ${formatLimit(row.key, row.limit)}`}
        </span>
      </div>
      {share !== null && (
        <div
          role="progressbar"
          aria-label={`${label} used`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={full ? "h-full bg-danger" : "h-full bg-link"}
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
      {full && <p className="text-sm font-semibold text-danger">Full. Nothing new can be added.</p>}
      {nextName !== null && row.next !== null && (
        <p className="text-sm text-muted-foreground">
          {nextName} plan: {formatLimit(row.key, row.next)}
          {row.key === "mapHistoryDays" ? " back" : ""}
        </p>
      )}
    </li>
  );
}

export function Usage({ paid = false }: { paid?: boolean }) {
  const usage = useQuery({
    queryKey: queryKeys.teamUsage,
    queryFn: () => api.get(usageResponseSchema, "/api/team/usage"),
  });
  const data = usage.data;
  const nextName = data?.next ? PLANS[data.next].label : null;
  return (
    <div className="flex w-full flex-col gap-[22px] px-5 pt-6 pb-6 md:mx-auto md:max-w-[512px] md:px-8 md:pt-7 md:pb-10">
      <h1 className="text-title font-bold tracking-[-0.02em]">Plan and usage</h1>
      {usage.isPending ? (
        <ListSkeleton rows={4} />
      ) : !data ? (
        <ErrorNote error={usage.error} fallback="Couldn't load your plan. Try again." />
      ) : (
        <>
          <PlanSummary data={data} />
          <BillingSection paid={paid} />
          <section className="flex flex-col gap-2.5">
            <h2 className={sectionTitle}>Limits</h2>
            <ul className={card}>
              {data.limits.map((row) => (
                <LimitRow key={row.key} row={row} nextName={nextName} />
              ))}
            </ul>
          </section>
          <p className="text-sm text-muted-foreground">
            Reaching a limit never removes or hides anything. It only stops adding more until
            there&apos;s room.
          </p>
        </>
      )}
    </div>
  );
}
