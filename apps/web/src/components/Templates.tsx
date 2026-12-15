import {
  can,
  formatZonedTime,
  listTemplatesResponseSchema,
  projectPeopleResponseSchema,
  okResponseSchema,
  queryKeys,
  type Template,
  templateMeta,
  useTemplateResponseSchema,
  WEEKDAY_NAMES,
  ROLE_LABELS,
  zonedDateTime,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon, PlusIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { actorOf, useMe, useTeamTimeZone } from "@/lib/me";
import { invalidateTask } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";
import { GallerySubmissions, ShareToGallery } from "@/components/Gallery";

export const templatesQuery = {
  queryKey: queryKeys.templates,
  queryFn: () => api.get(listTemplatesResponseSchema, "/api/templates"),
};

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";

function repeatNote(template: Template, timeZone: string) {
  if (template.playbook) {
    return `Playbook for new ${ROLE_LABELS[template.playbook.role].toLowerCase()}s, on ${
      template.playbook.projectName ?? "its project"
    }. Pick it when you add someone and their tasks start the day they first sign in.`;
  }
  if (!template.repeat) return "Runs once.";
  const at = zonedDateTime("2026-01-01", template.repeat.time, timeZone);
  const when = formatZonedTime(at, timeZone, { short: true });
  return `Repeats every ${WEEKDAY_NAMES[template.repeat.weekday]} at ${when}, on ${
    template.repeat.projectName ?? "its project"
  }. Tasks appear a day before.`;
}

function stepWhen(template: Template, dayOffset: number) {
  if (template.repeat) return WEEKDAY_NAMES[template.repeat.weekday]?.slice(0, 3) ?? "";
  return `Day ${dayOffset + 1}`;
}

function UseTemplate({ template }: { template: Template }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const projects = me?.projects ?? [];
  const timeZone = useTeamTimeZone();
  const [projectId, setProjectId] = useState(
    template.repeat?.projectId ?? template.playbook?.projectId ?? "",
  );
  const chosen = projectId || projects[0]?.id || "";
  const [today] = useState(() => zonedDay(Date.now(), timeZone));
  const [startDay, setStartDay] = useState(today);
  const forNewPerson = template.steps.some((step) => step.forNewPerson);
  const [personId, setPersonId] = useState("");
  // The new person has to be able to see the project to be given its steps.
  const people = useQuery({
    queryKey: queryKeys.projectPeople(chosen),
    queryFn: () => api.get(projectPeopleResponseSchema, `/api/projects/${chosen}/people`),
    enabled: forNewPerson && Boolean(chosen),
  });
  const actor = actorOf(me);
  const canUse =
    actor !== null && can(actor, "create_task", { projectId: chosen, assigneeId: null });

  const use = useMutation({
    mutationFn: () =>
      api.post(useTemplateResponseSchema, `/api/templates/${template.id}/use`, {
        projectId: chosen,
        startDay,
        personId: personId || null,
      }),
    onSuccess: () => invalidateTask(queryClient),
  });
  const count = template.steps.length;

  return (
    <>
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5">
        <div className="grid grid-cols-2 gap-2.5">
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={fieldLabel}>For</span>
            <select
              value={chosen}
              onChange={(e) => {
                setProjectId(e.target.value);
                setPersonId("");
              }}
              className={cn(field, "cursor-pointer")}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={fieldLabel}>Starting</span>
            <input
              type="date"
              value={startDay}
              onChange={(e) => setStartDay(e.target.value)}
              className={field}
            />
          </label>
          {forNewPerson && people.data && (
            <label className="col-span-2 flex min-w-0 flex-col gap-1.5">
              <span className={fieldLabel}>The new person</span>
              <select
                value={personId}
                onChange={(e) => setPersonId(e.target.value)}
                className={cn(field, "cursor-pointer")}
              >
                <option value="">Nobody yet</option>
                {people.data.people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="flex flex-col">
          {template.steps.map((step, index) => (
            <div
              key={index}
              data-testid="template-step"
              className={cn(
                "flex items-center gap-2.5 py-2.5",
                index > 0 && "border-t border-muted",
              )}
            >
              <span className="w-[52px] flex-none text-xs font-semibold text-muted-foreground">
                {stepWhen(template, step.dayOffset)}
              </span>
              <span className="min-w-0 flex-1 text-base leading-[1.35]">
                {step.title}
                {(step.checklist.length > 0 || step.guideTitle) && (
                  <span className="block text-xs text-muted-foreground">
                    {[
                      step.checklist.length > 0 &&
                        `${step.checklist.length} checklist ${step.checklist.length === 1 ? "item" : "items"}`,
                      step.guideTitle && `Guide: ${step.guideTitle}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
              </span>
              {step.forNewPerson && (
                <span
                  data-testid="step-new-person"
                  className="flex-none rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground"
                >
                  New person
                </span>
              )}
              {step.assigneeName && (
                <span title={step.assigneeName}>
                  <Avatar name={step.assigneeName} size={26} />
                  <span className="sr-only">{step.assigneeName}</span>
                </span>
              )}
            </div>
          ))}
        </div>
        <div className="text-sm text-muted-foreground">
          {repeatNote(template, timeZone)} Steps move past a person&apos;s away days. You can change
          any date or person after creating.
        </div>
      </section>

      {use.data && (
        <p role="status" className="rounded-lg bg-ok-soft p-3 text-base font-semibold text-ok">
          Created {use.data.created} {use.data.created === 1 ? "task" : "tasks"}.
          {use.data.unassigned > 0 &&
            ` ${use.data.unassigned} ${use.data.unassigned === 1 ? "has" : "have"} nobody yet, because that person can't see this project.`}{" "}
          <Link to="/tasks" className="underline">
            See tasks
          </Link>
        </p>
      )}
      {use.isError && (
        <ErrorNote
          error={use.error}
          fallback="Those tasks weren't created. Check your connection and try again."
        />
      )}

      {canUse ? (
        <button
          type="button"
          disabled={use.isPending || !chosen || !startDay}
          onClick={() => use.mutate()}
          className="h-[50px] cursor-pointer rounded-md bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
        >
          Create {count} {count === 1 ? "task" : "tasks"}
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Only people who can create tasks for others can use templates. Ask an admin.
        </p>
      )}
    </>
  );
}

export function Templates() {
  const me = useMe();
  const queryClient = useQueryClient();
  const list = useQuery(templatesQuery);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const templates = list.data?.templates ?? [];
  const picked = templates.find((t) => t.id === pickedId) ?? templates[0];
  const actor = actorOf(me);
  const isAdmin = actor !== null && can(actor, "manage_templates");
  const mayShare = actor !== null && can(actor, "submit_to_gallery");

  const archive = useMutation({
    mutationFn: (id: string) => api.post(okResponseSchema, `/api/templates/${id}/archive`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.templates }),
  });

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col">
      <header className="flex flex-col gap-1 px-5 pt-3 pb-2">
        <div className="flex items-center justify-between">
          <Link
            to="/tasks/new"
            className="-ml-2 flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
          >
            <BackIcon size={20} />
            New task
          </Link>
          {isAdmin && (
            <Link
              to="/templates/new"
              className="flex min-h-11 items-center gap-1 rounded-md bg-button hover:bg-button-hover px-3 text-base font-semibold text-button-foreground no-underline hover:text-button-foreground"
            >
              <PlusIcon size={16} />
              New
            </Link>
          )}
        </div>
        <h1 className="text-stat font-bold tracking-[-0.02em]">Templates</h1>
        <div className="text-base text-muted-foreground">Create a whole set of tasks in one go</div>
      </header>

      <div className="flex flex-col gap-4 px-4 pt-2 pb-6">
        {list.isPending && <ListSkeleton />}
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load templates. Reload to try again." />
        )}
        {list.data && templates.length === 0 && (
          <p className="text-base text-muted-foreground">
            No templates yet.{isAdmin ? " Add one for work that comes round again." : ""}
          </p>
        )}
        {templates.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-0.5">
            {templates.map((template) => {
              const on = template.id === picked?.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPickedId(template.id)}
                  className={cn(
                    "flex min-h-[84px] w-[150px] flex-none cursor-pointer flex-col gap-1 rounded-lg p-3 text-left text-foreground",
                    on
                      ? "border-[1.5px] border-primary bg-accent/30"
                      : "border border-border bg-card",
                  )}
                >
                  <span className="text-base leading-[1.3] font-semibold">{template.title}</span>
                  <span className="text-xs text-muted-foreground">{templateMeta(template)}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Keyed so each template starts with its own project and a clean result message. */}
        {picked && <UseTemplate key={picked.id} template={picked} />}

        {picked && isAdmin && (
          <div className="flex items-center gap-4">
            <Link
              to="/templates/$id/edit"
              params={{ id: picked.id }}
              className="flex min-h-11 items-center text-sm font-semibold no-underline"
            >
              Edit this template
            </Link>
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Archive "${picked.title}"? It stops repeating.`)) {
                  archive.mutate(picked.id);
                }
              }}
              className="min-h-11 cursor-pointer text-sm font-semibold text-danger"
            >
              Archive
            </button>
          </div>
        )}
        {archive.isError && (
          <ErrorNote error={archive.error} fallback="Couldn't archive that. Try again." />
        )}
        {picked && mayShare && <ShareToGallery key={`gallery-${picked.id}`} template={picked} />}
        <GallerySubmissions />
        <Link to="/gallery" className="flex min-h-11 w-fit items-center text-sm font-semibold">
          Browse the template gallery
        </Link>
      </div>
    </div>
  );
}
