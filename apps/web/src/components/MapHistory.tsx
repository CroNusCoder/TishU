import { mapHistoryResponseSchema, queryKeys } from "@tishu/shared";
import { api } from "@/lib/api";
import { dayLabel } from "@/lib/map-history";
import { cn } from "@/lib/utils";

// Step 3.07: a date slider on the laptop map, and "Compare with last week".

export const historyQuery = (day: string) => ({
  queryKey: queryKeys.mapHistory(day),
  queryFn: () => api.get(mapHistoryResponseSchema, `/api/projects/history?day=${day}`),
  // A past day doesn't change, apart from the night its snapshot is taken.
  staleTime: 10 * 60_000,
});

export function HistoryControls({
  days,
  day,
  onDay,
  compare,
  onCompare,
  note,
  changes,
}: {
  /** Oldest first, ending with today. */
  days: string[];
  day: string;
  onDay: (day: string) => void;
  compare: boolean;
  onCompare: (on: boolean) => void;
  /** Why there is nothing to show yet, or that no snapshot was taken that day. */
  note: string | null;
  /** What changed in the week before, while comparing. */
  changes: string | null;
}) {
  const index = Math.max(0, days.indexOf(day));
  const today = days.at(-1);
  const shown = day === today ? "Today" : dayLabel(day);
  return (
    <div className="flex flex-col gap-1.5" data-testid="map-history">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <label className="flex min-h-11 items-center gap-3 text-sm font-semibold text-foreground">
          Day on the map
          <input
            type="range"
            min={0}
            max={days.length - 1}
            step={1}
            value={index}
            disabled={days.length < 2}
            aria-valuetext={shown}
            onChange={(event) => onDay(days[Number(event.target.value)] ?? day)}
            className="h-11 w-56 cursor-pointer accent-primary disabled:cursor-default"
          />
        </label>
        <output
          data-testid="map-history-day"
          className={cn(
            "rounded-md px-2.5 py-1 text-sm font-semibold",
            day === today ? "bg-muted text-foreground" : "bg-accent text-link",
          )}
        >
          {shown}
        </output>
        {day !== today && (
          <button
            type="button"
            onClick={() => today && onDay(today)}
            className="min-h-11 cursor-pointer rounded-md border border-border px-3 text-sm font-semibold text-foreground"
          >
            Back to today
          </button>
        )}
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold text-foreground">
          <input
            type="checkbox"
            checked={compare}
            onChange={(event) => onCompare(event.target.checked)}
            className="size-[22px] accent-primary"
          />
          Compare with last week
        </label>
      </div>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {changes && (
        <p className="text-sm text-foreground" data-testid="map-history-changes" aria-live="polite">
          {changes}
        </p>
      )}
    </div>
  );
}
