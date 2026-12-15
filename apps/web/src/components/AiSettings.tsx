import {
  AI_FEATURE_LABELS,
  type AiFeature,
  aiFeatureSchema,
  type AiOverviewResponse,
  aiOverviewResponseSchema,
  formatUsd,
  LANGUAGES,
  type LanguageCode,
  languageLabel,
  MAX_TEAM_LANGUAGES,
  MICROS_PER_USD,
  okResponseSchema,
  queryKeys,
  type UpdateAiRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { useTeamTimeZone } from "@/lib/me";

// Step 4.01: no design file. Built from the tokens and the Team screen's cards; screenshots wait for the owner's approval.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const row =
  "flex min-h-[50px] items-center justify-between gap-3 px-3.5 text-md [&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted";

function featureLabel(feature: string) {
  const parsed = aiFeatureSchema.safeParse(feature);
  return parsed.success ? AI_FEATURE_LABELS[parsed.data as AiFeature] : feature;
}

function monthName(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone }).format(ms);
}

const calls = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

function Spend({ data }: { data: AiOverviewResponse }) {
  const budget = data.effectiveBudgetMicros;
  const share = budget > 0 ? Math.min(1, data.spentMicros / budget) : 1;
  const used = data.spentMicros >= budget;
  return (
    <div className={`${card} gap-2.5 p-3.5`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-title font-bold tracking-[-0.02em]">
          {formatUsd(data.spentMicros)}
        </span>
        <span className="text-base text-muted-foreground">of {formatUsd(budget)} this month</span>
      </div>
      <div
        role="progressbar"
        aria-label="AI budget used this month"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(share * 100)}
        className="h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={used ? "h-full bg-danger" : "h-full bg-link"}
          style={{ width: `${share * 100}%` }}
        />
      </div>
      {used && (
        <p role="status" className="text-sm font-semibold text-danger">
          The budget is used up, so AI features are off until next month.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Estimated from the size of each request at list prices. The real bill comes from Anthropic.
      </p>
    </div>
  );
}

function Controls({ data }: { data: AiOverviewResponse }) {
  const queryClient = useQueryClient();
  const [budget, setBudget] = useState(() =>
    data.budgetMicros === null ? "" : (data.budgetMicros / MICROS_PER_USD).toFixed(2),
  );
  const update = useMutation({
    mutationFn: (change: UpdateAiRequest) => api.patch(okResponseSchema, "/api/ai", change),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.aiOverview }),
        queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus }),
      ]),
  });
  const max = data.maxBudgetMicros / MICROS_PER_USD;
  const saveBudget = () => {
    const trimmed = budget.trim();
    update.mutate({ monthlyBudgetUsd: trimmed === "" ? null : Number(trimmed) });
  };

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Settings</h2>
      <div className={card}>
        <label className={row}>
          AI features for this team
          <input
            type="checkbox"
            checked={data.teamEnabled}
            disabled={!data.canManage || update.isPending}
            onChange={(e) => update.mutate({ enabled: e.target.checked })}
            className="size-[22px] accent-primary"
          />
        </label>
        <label className={`${row} py-2.5`}>
          <span className="flex flex-col">
            Check before handing in
            <span className="text-sm text-muted-foreground">
              Whoever hands in work can see the AI's pre-review of it first. Reviewers always can.
            </span>
          </span>
          <input
            type="checkbox"
            checked={data.preReviewOwn}
            disabled={!data.canManage || update.isPending}
            onChange={(e) => update.mutate({ preReviewOwn: e.target.checked })}
            className="size-[22px] flex-none accent-primary"
          />
        </label>
        <div className={`${row} flex-wrap py-2.5`}>
          <label htmlFor="ai-budget" className="flex flex-col">
            Monthly budget
            <span className="text-sm text-muted-foreground">
              Up to {formatUsd(data.maxBudgetMicros)}. Empty uses that.
            </span>
          </label>
          {data.canManage ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                saveBudget();
              }}
            >
              <span className="text-muted-foreground">$</span>
              <input
                id="ai-budget"
                inputMode="decimal"
                type="number"
                min={0}
                max={max}
                step={0.01}
                value={budget}
                placeholder={max.toFixed(2)}
                onChange={(e) => setBudget(e.target.value)}
                className="min-h-11 w-24 rounded-md border border-border bg-background px-2.5 text-md"
              />
              <button
                type="submit"
                disabled={update.isPending}
                className="min-h-11 cursor-pointer rounded-lg bg-button px-3.5 text-base font-semibold text-button-foreground hover:bg-button-hover"
              >
                Save
              </button>
            </form>
          ) : (
            <span id="ai-budget" className="font-semibold">
              {formatUsd(data.effectiveBudgetMicros)}
            </span>
          )}
        </div>
        <Languages data={data} onChange={(languages) => update.mutate({ languages })} />
      </div>
      {!data.canManage && (
        <p className="text-sm text-muted-foreground">Only the owner can change these.</p>
      )}
      {update.isError && (
        <ErrorNote error={update.error} fallback="Couldn't save that. Try again." />
      )}
    </section>
  );
}

/**
 * Step 4.03: the languages tasks and guides can be translated into. The guide's founder step "say which languages"
 * starts as English and Hindi; the owner changes it here.
 */
function Languages({
  data,
  onChange,
}: {
  data: AiOverviewResponse;
  onChange: (languages: LanguageCode[]) => void;
}) {
  const chosen = new Set(data.languages);
  const toggle = (code: LanguageCode, on: boolean) =>
    onChange(LANGUAGES.map((l) => l.code).filter((c) => (c === code ? on : chosen.has(c))));
  return (
    <fieldset className={`${row} flex-col items-stretch gap-2 py-2.5`}>
      <legend className="sr-only">Translation languages</legend>
      <span className="flex flex-col">
        Translation languages
        <span className="text-sm text-muted-foreground">
          What tasks and guides can be read in. Up to {MAX_TEAM_LANGUAGES}.
        </span>
      </span>
      <div className="flex flex-wrap gap-2">
        {LANGUAGES.filter(({ code }) => data.canManage || chosen.has(code)).map(({ code }) => {
          const on = chosen.has(code);
          const full = !on && chosen.size >= MAX_TEAM_LANGUAGES;
          const last = on && chosen.size === 1;
          return (
            <label
              key={code}
              className="flex min-h-11 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-base"
            >
              <input
                type="checkbox"
                checked={on}
                disabled={!data.canManage || full || last}
                onChange={(e) => toggle(code, e.target.checked)}
                className="size-[18px] accent-primary"
              />
              {languageLabel(code)}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function UsageList({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: { key: string; label: string; calls: number; costMicros: number }[];
  empty: string;
}) {
  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>{title}</h2>
      <div className={card}>
        {rows.length === 0 && (
          <p className="px-3.5 py-3 text-base text-muted-foreground">{empty}</p>
        )}
        {rows.map((r) => (
          <div key={r.key} className={row}>
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="shrink-0 text-base text-muted-foreground">
              {calls(r.calls)} ·{" "}
              <span className="font-semibold text-foreground">{formatUsd(r.costMicros)}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function AiSettings() {
  const timeZone = useTeamTimeZone();
  const overview = useQuery({
    queryKey: queryKeys.aiOverview,
    queryFn: () => api.get(aiOverviewResponseSchema, "/api/ai"),
  });
  const data = overview.data;

  return (
    <div className="flex w-full flex-col gap-[22px] px-5 pt-6 pb-6 md:mx-auto md:max-w-[512px] md:px-8 md:pt-7 md:pb-10 lg:max-w-[984px]">
      <div className="flex flex-col gap-0.5">
        <div className="text-sm font-semibold text-muted-foreground">
          {data ? monthName(data.month.start, timeZone) : " "}
        </div>
        <h1 className="text-title font-bold tracking-[-0.02em]">AI use</h1>
      </div>

      {overview.isPending && <ListSkeleton className="max-w-md" />}
      {overview.isError && (
        <ErrorNote error={overview.error} fallback="Couldn't load AI use. Reload to try again." />
      )}

      {data && !data.deploymentReady && (
        <div
          role="status"
          className="max-w-md rounded-lg bg-warn-soft px-3.5 py-2.5 text-sm font-semibold text-warn"
        >
          AI isn't set up on this server yet, so nobody can use it. It needs an Anthropic account
          and key.
        </div>
      )}

      {data && (
        <div className="flex flex-col gap-[22px] lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
          <div className="flex min-w-0 flex-col gap-[22px]">
            <section className="flex max-w-md flex-col gap-2.5">
              <h2 className={sectionTitle}>This month</h2>
              <Spend data={data} />
            </section>
            <Controls key={`${data.budgetMicros}`} data={data} />
          </div>
          <div className="flex min-w-0 flex-col gap-[22px]">
            <UsageList
              title="By feature"
              empty="No AI use yet this month."
              rows={data.byFeature.map((r) => ({
                key: r.feature,
                label: featureLabel(r.feature),
                calls: r.calls,
                costMicros: r.costMicros,
              }))}
            />
            <UsageList
              title="By person"
              empty="No AI use yet this month."
              rows={data.byPerson.map((r) => ({
                key: r.memberId ?? "gone",
                label: r.name ?? "Someone who has left",
                calls: r.calls,
                costMicros: r.costMicros,
              }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
