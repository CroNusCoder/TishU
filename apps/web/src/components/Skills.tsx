import {
  MAX_SKILL_NAME,
  MAX_TASK_SKILLS,
  queryKeys,
  type SkillMapResponse,
  skillMapResponseSchema,
  skillNameKey,
  skillsResponseSchema,
  suggestAssigneesResponseSchema,
  tidySkillName,
} from "@tishu/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useId, useState } from "react";
import { api } from "@/lib/api";
import type { PickedSkill } from "@/lib/skills";
import { cn } from "@/lib/utils";

// Skill map (step 2.10): the skill picker and assignee suggestions in New task and task edit, and the skill pieces of
// the Team screen. There is no design file; these follow the guide's no-design rule and the Team and task cards.

export const skillsQuery = queryOptions({
  queryKey: queryKeys.skills,
  staleTime: 60_000,
  queryFn: () => api.get(skillsResponseSchema, "/api/skills"),
});

export const skillMapQuery = queryOptions({
  queryKey: queryKeys.skillMap,
  staleTime: 60_000,
  queryFn: () => api.get(skillMapResponseSchema, "/api/skills/map"),
});

const chip =
  "inline-flex min-h-11 items-center gap-1 rounded-sm border border-border bg-card pl-3 text-base font-medium text-foreground";

/** Pick from the team's skills or type a new one. Up to five. */
export function SkillPicker({
  value,
  onChange,
  label = "Add a skill",
}: {
  value: PickedSkill[];
  onChange: (next: PickedSkill[]) => void;
  /** The input's name for screen readers, so several pickers on one form can be told apart. */
  label?: string;
}) {
  const [text, setText] = useState("");
  const inputId = useId();
  const list = useQuery(skillsQuery);
  const full = value.length >= MAX_TASK_SKILLS;
  const typed = skillNameKey(text);
  const has = (name: string) =>
    value.some((skill) => skillNameKey(skill.name) === skillNameKey(name));

  const add = (skill: PickedSkill) => {
    if (full || has(skill.name) || !tidySkillName(skill.name)) return;
    onChange([...value, { ...skill, name: tidySkillName(skill.name) }]);
    setText("");
  };
  const addTyped = () => {
    const known = list.data?.skills.find((skill) => skillNameKey(skill.name) === typed);
    add(known ? { id: known.id, name: known.name } : { name: text });
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addTyped();
    }
  };

  const offers = (list.data?.skills ?? [])
    .filter(
      (skill) => !has(skill.name) && (typed === "" || skillNameKey(skill.name).includes(typed)),
    )
    .slice(0, 6);
  const isNew =
    typed !== "" && !has(text) && !list.data?.skills.some((s) => skillNameKey(s.name) === typed);

  return (
    <div className="flex flex-col gap-2" data-testid="skill-picker">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Skills on this task">
          {value.map((skill) => (
            <li key={skillNameKey(skill.name)} className={chip}>
              {skill.name}
              <button
                type="button"
                aria-label={`Remove ${skill.name}`}
                onClick={() => onChange(value.filter((other) => other !== skill))}
                className="flex size-11 cursor-pointer items-center justify-center text-lg text-muted-foreground"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-xs text-muted-foreground">
          {MAX_TASK_SKILLS} skills is the most a task can have.
        </p>
      ) : (
        <div className="flex gap-2">
          <label htmlFor={inputId} className="sr-only">
            {label}
          </label>
          <input
            id={inputId}
            value={text}
            maxLength={MAX_SKILL_NAME}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
            placeholder="Add a skill, like Python or Video editing"
            className="h-12 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-md text-foreground"
          />
          {isNew && (
            <button
              type="button"
              onClick={addTyped}
              className="min-h-11 flex-none cursor-pointer rounded-md border border-border bg-card px-3 text-base font-semibold text-link"
            >
              Add “{tidySkillName(text)}”
            </button>
          )}
        </div>
      )}
      {!full && offers.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Skills your team uses">
          {offers.map((skill) => (
            <button
              key={skill.id}
              type="button"
              onClick={() => add({ id: skill.id, name: skill.name })}
              className="min-h-11 cursor-pointer rounded-sm bg-accent px-3 text-sm font-semibold text-link"
            >
              + {skill.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Up to three people with the most finished tasks in the chosen skills. A suggestion only: tapping one picks them, and
 * the full list stays above. Skills typed in just now have no history, so only skills from the list count.
 */
export function AssigneeSuggestions({
  projectId,
  skills,
  dueAt,
  chosen,
  onPick,
}: {
  projectId: string;
  skills: PickedSkill[];
  dueAt: number | null;
  chosen: string | null;
  onPick: (memberId: string) => void;
}) {
  const ids = skills.flatMap((skill) => (skill.id ? [skill.id] : [])).join(",");
  const suggestions = useQuery({
    queryKey: queryKeys.skillSuggestions(projectId, ids, dueAt),
    enabled: projectId !== "" && ids !== "",
    staleTime: 30_000,
    queryFn: () =>
      api.get(
        suggestAssigneesResponseSchema,
        `/api/skills/suggest?projectId=${encodeURIComponent(projectId)}&skillIds=${encodeURIComponent(ids)}${dueAt ? `&dueAt=${dueAt}` : ""}`,
      ),
  });
  if (ids === "" || !suggestions.data) return null;
  const people = suggestions.data.suggestions;

  return (
    <div className="flex flex-col gap-2" data-testid="assignee-suggestions">
      <span className="text-xs font-semibold text-muted-foreground">
        Suggested for these skills
      </span>
      {people.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nobody has finished a task with these skills yet.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {people.map((person) => (
            <button
              key={person.memberId}
              type="button"
              aria-pressed={chosen === person.memberId}
              onClick={() => onPick(person.memberId)}
              data-testid="suggestion"
              className={cn(
                "flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-sm px-3 py-1.5 text-left",
                chosen === person.memberId
                  ? "border-2 border-primary bg-accent"
                  : "border border-dashed border-border bg-card",
              )}
            >
              <span className="text-base font-semibold text-foreground">{person.name}</span>
              <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                {person.approved !== null && (
                  <span>
                    {person.approved} done in these skills · {person.openTasks} open
                  </span>
                )}
                {person.away && (
                  <span data-testid="suggestion-away" className="font-semibold text-warn">
                    Away
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A member's top skills under their name on the Team screen, with counts where the viewer may see them. */
export function TopSkills({ person }: { person: SkillMapResponse["people"][number] | undefined }) {
  if (!person || person.top.length === 0) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5" aria-label={`${person.name}'s top skills`}>
      {person.top.map((skill) => (
        <li
          key={skill.skillId}
          data-testid="top-skill"
          className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-link"
        >
          {skill.name}
          {skill.approved !== null && <span className="font-medium"> · {skill.approved}</span>}
        </li>
      ))}
    </ul>
  );
}

/** People × skills, for owners, admins and leads. Each cell is finished tasks, with first-time approvals below. */
export function SkillGrid({ map, youId }: { map: SkillMapResponse; youId: string }) {
  const grid = map.grid;
  if (!grid) return null;
  const cell = (memberId: string, skillId: string) =>
    grid.cells.find((c) => c.memberId === memberId && c.skillId === skillId);
  const people = map.people.filter((person) =>
    grid.cells.some((c) => c.memberId === person.memberId),
  );

  return (
    <section className="flex min-w-0 flex-col gap-2.5" data-testid="skill-grid">
      <h2 className="text-sm font-semibold text-muted-foreground">Skill map</h2>
      {grid.skills.length === 0 ? (
        <div className="rounded-lg border border-border bg-card px-3.5 py-3 text-sm text-muted-foreground">
          Add skills to tasks. When a task is done, it counts here for the person who did it.
        </div>
      ) : (
        <>
          <div
            tabIndex={0}
            role="region"
            aria-label="Skill map, scrolls sideways"
            className="overflow-x-auto rounded-lg border border-border bg-card"
          >
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="sticky left-0 bg-card px-3 py-2.5 text-left font-semibold text-muted-foreground"
                  >
                    Person
                  </th>
                  {grid.skills.map((skill) => (
                    <th
                      key={skill.id}
                      scope="col"
                      className="min-w-[84px] px-2 py-2.5 text-center font-semibold text-muted-foreground"
                    >
                      {skill.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {people.map((person) => (
                  <tr key={person.memberId} className="border-t border-muted">
                    <th
                      scope="row"
                      className="sticky left-0 bg-card px-3 py-2.5 text-left font-semibold whitespace-nowrap text-foreground"
                    >
                      {person.memberId === youId ? "You" : person.name}
                    </th>
                    {grid.skills.map((skill) => {
                      const found = cell(person.memberId, skill.id);
                      return (
                        <td key={skill.id} className="px-2 py-2 text-center">
                          {found ? (
                            <span className="inline-flex flex-col items-center leading-tight">
                              <span className="text-md font-bold text-foreground">
                                {found.approved}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {found.firstTime} first time
                              </span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground" aria-label="none">
                              ·
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Finished tasks with each skill, and how many were accepted on the first try. Only tasks
            in projects you can see are counted.
          </p>
        </>
      )}
    </section>
  );
}
