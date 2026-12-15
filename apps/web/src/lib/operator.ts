import { type OperatorAuditEntry, type OperatorTeam, OPERATOR_ACTION_LABELS } from "@tishu/shared";
import { formatBytes } from "@/lib/data-controls";

// Step 5.07: words and numbers for the operator console. Times are shown in the operator's own browser timezone; a
// team's last active day is already a day in the team's timezone, from the server.

/** Millionths of a US dollar as money: "$0.01" for a cent, "$12.35", "$0" for nothing. */
export function formatMicros(micros: number): string {
  if (micros <= 0) return "$0";
  const dollars = micros / 1_000_000;
  if (dollars < 0.01) return "<$0.01";
  return `$${dollars.toFixed(2)}`;
}

export function formatWhen(at: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone && { timeZone }),
  }).format(at);
}

export function formatDay(at: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(timeZone && { timeZone }),
  }).format(at);
}

/** "Team plan until Jan 31, 2027", "Free plan", "Team plan (paid)". The day it ends is the team's own day. */
export function planLine(team: OperatorTeam): string {
  const name = team.plan === "team" ? "Team plan" : "Free plan";
  if (team.billingStatus && team.billingStatus !== "canceled") return `${name} (paid)`;
  if (team.planUntil !== null && team.storedPlan !== "free") {
    // The grant runs to the end of its last day; show that day, not the instant after it.
    return `${name} until ${formatDay(team.planUntil - 1, team.timezone)}`;
  }
  return name;
}

/** The team's numbers, in the order the card shows them. Never anything about its work. */
export function teamNumbers(team: OperatorTeam): { label: string; value: string }[] {
  return [
    { label: "Members", value: String(team.members) },
    { label: "Guests", value: String(team.guests) },
    { label: "Last active", value: team.lastActiveDay ?? "Never" },
    { label: "Storage", value: formatBytes(team.storageBytes) },
    { label: "AI this month", value: formatMicros(team.aiMonthMicros) },
    {
      label: "Requests, 7 days",
      value: team.requests7d === null ? "—" : team.requests7d.toLocaleString("en"),
    },
  ];
}

/** One line of the operator log: what happened, to which team or entry, and why. */
export function auditLine(entry: OperatorAuditEntry): string {
  const label = OPERATOR_ACTION_LABELS[entry.action];
  const reason = entry.detail && typeof entry.detail.reason === "string" ? entry.detail.reason : "";
  const subject = entry.teamId ? ` · team ${entry.teamId}` : "";
  return `${label}${subject}${reason ? ` · “${reason}”` : ""}`;
}

/** A plan grant's last day as the API wants it: an ISO day, or null for no end. */
export function untilDay(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}
