import {
  endsInText,
  type GoalStatus,
  type MapOverlay,
  type MapOverlaysResponse,
  zonedDay,
} from "@tishu/shared";

// Step 3.06: what each map box says while an overlay is on. Kept free of React so it can be tested on its own.

export type OverlayChoice = MapOverlay | "none";

/** What a box shows while an overlay is on: one short line in a pill, coloured by how much it matters. */
export type OverlayMark = { text: string; tone: string };

const WARN = "bg-warn-soft text-warn";
export const GOAL_TONE: Record<GoalStatus, string> = {
  on_track: "bg-ok-soft text-ok",
  at_risk: "bg-warn-soft text-warn",
  done: "bg-accent text-link",
  dropped: "bg-muted text-foreground",
};

/** Whole team days from today to someone's last day, on the team's clock. */
export function daysUntil(endsOn: number, now: number, timeZone: string) {
  const from = Date.parse(zonedDay(now, timeZone));
  const to = Date.parse(zonedDay(endsOn, timeZone));
  return Math.round((to - from) / 86_400_000);
}

const firstName = (name: string) => name.split(" ")[0] ?? name;

export function overlayMarks(
  choice: OverlayChoice,
  data: MapOverlaysResponse | undefined,
  now: number,
  timeZone: string,
) {
  const marks = new Map<string, OverlayMark>();
  if (!data || choice === "none") return marks;
  if (choice === "guides") {
    for (const project of data.guides.missing)
      marks.set(project.id, { text: "No guide", tone: WARN });
  } else if (choice === "ending") {
    const names = new Map<string, string[]>();
    for (const person of data.ending) {
      for (const project of person.projects) {
        names.set(project.id, [...(names.get(project.id) ?? []), person.name]);
      }
    }
    for (const [id, list] of names) {
      const first = data.ending.find((person) => person.name === list[0]);
      const text =
        list.length === 1 && first
          ? `${firstName(first.name)}: ${endsInText(daysUntil(first.endsOn, now, timeZone)).toLowerCase()}`
          : `${list.length} people ending soon`;
      marks.set(id, { text, tone: WARN });
    }
  } else if (choice === "workload") {
    for (const branch of data.workload.heavy) {
      marks.set(branch.id, {
        text: `${firstName(branch.personName)} holds ${branch.held} of ${branch.open}`,
        tone: WARN,
      });
    }
  } else {
    const linked = new Map<string, MapOverlaysResponse["goals"]>();
    for (const goal of data.goals) {
      for (const project of goal.projects) {
        linked.set(project.id, [...(linked.get(project.id) ?? []), goal]);
      }
    }
    for (const [id, list] of linked) {
      const [first] = list;
      if (!first) continue;
      const more = list.length > 1 ? ` +${list.length - 1}` : "";
      marks.set(id, { text: `${first.title}${more}`, tone: GOAL_TONE[first.status] });
    }
  }
  return marks;
}
