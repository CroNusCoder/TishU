import {
  endsInText,
  GOAL_STATUS_LABELS,
  MAP_OVERLAYS,
  type MapOverlay,
  type MapOverlaysResponse,
  mapOverlaysResponseSchema,
  OVERLAY_LABELS,
  OVERLAY_LEGENDS,
  queryKeys,
} from "@tishu/shared";
import type { ReactNode } from "react";
import { api } from "@/lib/api";
import { daysUntil, GOAL_TONE, type OverlayChoice } from "@/lib/map-overlays";
import { cn } from "@/lib/utils";

// Step 3.06: one overlay at a time on the project map, on top of the health colours.

export const overlaysQuery = {
  queryKey: queryKeys.mapOverlays,
  queryFn: () => api.get(mapOverlaysResponseSchema, "/api/projects/overlays"),
};

/** The overlay switch: off, or one overlay. Radio buttons, so arrow keys move between them. */
export function OverlaySwitch({
  value,
  onChange,
}: {
  value: OverlayChoice;
  onChange: (value: OverlayChoice) => void;
}) {
  const choices: OverlayChoice[] = ["none", ...MAP_OVERLAYS];
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="sr-only">Show on the map</legend>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((choice) => (
          <label
            key={choice}
            className={cn(
              "flex min-h-11 cursor-pointer items-center rounded-md border px-3 text-sm font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              value === choice
                ? "border-transparent bg-accent text-link"
                : "border-border text-foreground",
            )}
          >
            <input
              type="radio"
              name="map-overlay"
              value={choice}
              checked={value === choice}
              onChange={() => onChange(choice)}
              className="sr-only"
            />
            {choice === "none" ? "Health only" : OVERLAY_LABELS[choice]}
          </label>
        ))}
      </div>
      {value !== "none" && (
        <p className="text-sm text-muted-foreground" data-testid="overlay-legend">
          {OVERLAY_LEGENDS[value]}
        </p>
      )}
    </fieldset>
  );
}

const item = "flex flex-col gap-0.5 border-b border-border py-2.5 last:border-b-0";

/** The same facts as a list, for phones (and for anyone who'd rather read than scan a map). */
export function OverlayList({
  choice,
  data,
  now,
  timeZone,
  failed,
}: {
  choice: OverlayChoice;
  data: MapOverlaysResponse | undefined;
  now: number;
  timeZone: string;
  failed: boolean;
}) {
  if (choice === "none") return null;
  if (failed) {
    return (
      <p role="alert" className="text-sm text-danger">
        Couldn&apos;t load this overlay. Reload to try again.
      </p>
    );
  }
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const { items, emptyText } = listFor(choice, data, now, timeZone);
  return (
    <section aria-label={`${OVERLAY_LABELS[choice]} list`} className="flex flex-col">
      {items.length === 0 ? (
        <p className="text-base text-muted-foreground" data-testid="overlay-empty">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-col">{items}</ul>
      )}
    </section>
  );
}

function listFor(
  choice: MapOverlay,
  data: MapOverlaysResponse,
  now: number,
  timeZone: string,
): { items: ReactNode[]; emptyText: string } {
  const names = (projects: { id: string; name: string; open?: number }[]) =>
    projects.map((p) => (p.open === undefined ? p.name : `${p.name} (${p.open} open)`)).join(", ");
  if (choice === "guides") {
    return {
      emptyText: "Every project with open tasks has a guide.",
      items: data.guides.missing.map((p) => (
        <li key={p.id} className={item} data-testid="overlay-item">
          <span className="font-semibold">{p.name}</span>
          <span className="text-sm text-muted-foreground">
            {p.open} open {p.open === 1 ? "task" : "tasks"}, no guide
          </span>
        </li>
      )),
    };
  }
  if (choice === "ending") {
    return {
      emptyText: "No one with open tasks leaves in the next 14 days.",
      items: data.ending.map((person) => (
        <li key={person.memberId} className={item} data-testid="overlay-item">
          <span className="font-semibold">
            {person.name}{" "}
            <span className="font-normal text-warn">
              · {endsInText(daysUntil(person.endsOn, now, timeZone)).toLowerCase()}
            </span>
          </span>
          <span className="text-sm text-muted-foreground">{names(person.projects)}</span>
        </li>
      )),
    };
  }
  if (choice === "workload") {
    return {
      emptyText: "No open tasks are assigned yet.",
      items: [
        ...data.workload.heavy.map((branch) => (
          <li key={`${branch.id}-${branch.memberId}`} className={item} data-testid="overlay-heavy">
            <span className="font-semibold">{branch.name}</span>
            <span className="text-sm text-warn">
              {branch.personName} holds {branch.held} of {branch.open} open tasks
            </span>
          </li>
        )),
        ...data.workload.people.map((person) => (
          <li key={person.id} className={item} data-testid="overlay-item">
            <span className="font-semibold">{person.name}</span>
            <span className="text-sm text-muted-foreground">
              {person.open} open · {person.dueThisWeek} due this week
            </span>
          </li>
        )),
      ],
    };
  }
  return {
    emptyText: "No goals this quarter are linked to projects you’re on.",
    items: data.goals.map((goal) => (
      <li key={goal.id} className={item} data-testid="overlay-item">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{goal.title}</span>
          <span
            className={cn("rounded-md px-2 py-0.5 text-xs font-semibold", GOAL_TONE[goal.status])}
          >
            {GOAL_STATUS_LABELS[goal.status]}
          </span>
        </span>
        <span className="text-sm text-muted-foreground">{names(goal.projects)}</span>
      </li>
    )),
  };
}
