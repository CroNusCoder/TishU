import {
  idResponseSchema,
  listMembersResponseSchema,
  MAX_TEMPLATE_STEPS,
  queryKeys,
  type SaveTemplateRequest,
  type Template,
  WEEKDAY_NAMES,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { CloseIcon } from "@/components/icons";
import { promptsQuery } from "@/components/Prompts";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";

type StepDraft = { day: string; title: string; assignee: string; prompt: string };

const blankStep = (day = "1"): StepDraft => ({ day, title: "", assignee: "", prompt: "" });
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field = "h-11 min-w-0 rounded-md border border-border bg-card px-2 text-base text-foreground";

/** New template, and Edit template when given one. No design for this: it follows NewTask.dc.html's form. */
export function TemplateForm({ template }: { template?: Template }) {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const members = useQuery({
    queryKey: queryKeys.members,
    queryFn: () => api.get(listMembersResponseSchema, "/api/members"),
  });
  const prompts = useQuery(promptsQuery);

  const [title, setTitle] = useState(template?.title ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(
    template?.steps.map((step) => ({
      day: String(step.dayOffset + 1),
      title: step.title,
      assignee: step.defaultAssigneeId ?? "",
      prompt: step.promptId ?? "",
    })) ?? [blankStep()],
  );
  const [repeats, setRepeats] = useState(Boolean(template?.repeat));
  const [weekday, setWeekday] = useState(template?.repeat?.weekday ?? 5);
  const [time, setTime] = useState(template?.repeat?.time ?? "18:00");
  const [projectId, setProjectId] = useState(template?.repeat?.projectId ?? "");
  const projects = me?.projects ?? [];
  const repeatProject = projectId || projects[0]?.id || "";

  const change = (index: number, fields: Partial<StepDraft>) =>
    setSteps(steps.map((step, i) => (i === index ? { ...step, ...fields } : step)));

  const save = useMutation({
    mutationFn: async () => {
      const body: SaveTemplateRequest = {
        title,
        steps: steps.map((step) => ({
          // Shown from Day 1, stored from 0. A repeat's steps are all on its one day unless they say otherwise.
          dayOffset: Math.max(0, Number(step.day) - 1),
          title: step.title,
          defaultAssigneeId: step.assignee || null,
          promptId: step.prompt || null,
        })),
        repeat: repeats ? { weekday, time, projectId: repeatProject } : null,
      };
      return template
        ? api.put(idResponseSchema, `/api/templates/${template.id}`, body)
        : api.post(idResponseSchema, "/api/templates", body);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.templates });
      await navigate({ to: "/templates" });
    },
  });
  const ready = title.trim() && steps.every((step) => step.title.trim() && Number(step.day) >= 1);

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (ready) save.mutate();
      }}
      className="mx-auto flex h-full w-full max-w-2xl flex-col bg-background"
    >
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to="/templates"
          className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
        >
          Cancel
        </Link>
        <h1 className="text-[17px] font-bold">{template ? "Edit template" : "New template"}</h1>
        <span className="w-[66px]" />
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-5">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Template name</span>
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-12 rounded-md border border-border bg-card px-3.5 text-md text-foreground"
          />
        </label>

        <div className="flex flex-col gap-2.5">
          <span className={fieldLabel}>Steps</span>
          {steps.map((step, index) => (
            <fieldset
              key={index}
              data-testid="step-editor"
              className="flex flex-col gap-2 rounded-md border border-border bg-card p-3"
            >
              <legend className="sr-only">Step {index + 1}</legend>
              <div className="flex items-center gap-2">
                <label className="flex w-[72px] flex-none flex-col gap-1 text-xs font-semibold text-muted-foreground">
                  Day
                  <input
                    type="number"
                    min={1}
                    max={366}
                    aria-label={`Step ${index + 1} day`}
                    value={step.day}
                    onChange={(e) => change(index, { day: e.target.value })}
                    className={field}
                  />
                </label>
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-semibold text-muted-foreground">
                  Task
                  <input
                    required
                    maxLength={200}
                    aria-label={`Step ${index + 1} task`}
                    value={step.title}
                    onChange={(e) => change(index, { title: e.target.value })}
                    className={field}
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Remove step ${index + 1}`}
                  disabled={steps.length === 1}
                  onClick={() => setSteps(steps.filter((_, i) => i !== index))}
                  className="mt-4 flex size-11 flex-none cursor-pointer items-center justify-center text-muted-foreground disabled:opacity-30"
                >
                  <CloseIcon size={14} />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label={`Step ${index + 1} person`}
                  value={step.assignee}
                  onChange={(e) => change(index, { assignee: e.target.value })}
                  className={field}
                >
                  <option value="">Nobody yet</option>
                  {members.data?.members
                    .filter((member) => member.status !== "revoked")
                    .map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                      </option>
                    ))}
                </select>
                <select
                  aria-label={`Step ${index + 1} prompt`}
                  value={step.prompt}
                  onChange={(e) => change(index, { prompt: e.target.value })}
                  className={field}
                >
                  <option value="">No prompt</option>
                  {prompts.data?.prompts.map((prompt) => (
                    <option key={prompt.id} value={prompt.id}>
                      {prompt.title}
                    </option>
                  ))}
                </select>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            disabled={steps.length >= MAX_TEMPLATE_STEPS}
            onClick={() => setSteps([...steps, blankStep(steps.at(-1)?.day ?? "1")])}
            className="min-h-11 cursor-pointer rounded-md border border-dashed border-control text-base text-muted-foreground disabled:opacity-50"
          >
            + Add a step
          </button>
        </div>

        <div className="flex flex-col gap-2.5 rounded-md border border-border bg-card p-3">
          <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-md">
            Repeat every week
            <input
              type="checkbox"
              checked={repeats}
              onChange={(e) => setRepeats(e.target.checked)}
              className="size-[22px] flex-none accent-primary"
            />
          </label>
          {repeats && (
            <div className="grid grid-cols-2 gap-2">
              <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted-foreground">
                On
                <select
                  value={weekday}
                  onChange={(e) => setWeekday(Number(e.target.value))}
                  className={field}
                >
                  {WEEKDAY_NAMES.map((name, index) => (
                    <option key={name} value={index}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted-foreground">
                Due at (IST)
                <input
                  type="time"
                  required
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className={field}
                />
              </label>
              <label className="col-span-2 flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted-foreground">
                In project
                <select
                  value={repeatProject}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={field}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="col-span-2 text-sm text-muted-foreground">
                The tasks appear a day before they&apos;re due.
              </p>
            </div>
          )}
        </div>

        {save.isError && (
          <p role="alert" className="text-sm text-danger">
            That didn&apos;t save. Check your connection and try again.
          </p>
        )}
      </div>

      <div className="border-t border-border bg-background px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="submit"
          disabled={save.isPending || !ready}
          className="h-[52px] w-full cursor-pointer rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
        >
          {template ? "Save changes" : "Add template"}
        </button>
      </div>
    </form>
  );
}
