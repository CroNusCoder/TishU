import {
  idResponseSchema,
  listMembersResponseSchema,
  MAX_STEP_CHECKLIST,
  MAX_TEMPLATE_CHECKLIST,
  MAX_TEMPLATE_STEPS,
  PLAYBOOK_ROLES,
  queryKeys,
  ROLE_LABELS,
  type SaveTemplateRequest,
  type Template,
  WEEKDAY_NAMES,
  zoneLabel,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { CloseIcon } from "@/components/icons";
import { promptsQuery } from "@/components/Prompts";
import { SkillPicker } from "@/components/Skills";
import { api } from "@/lib/api";
import { type PickedSkill, skillRefsOf } from "@/lib/skills";
import { guidesQuery } from "@/lib/guides";
import { useMe, useTeamTimeZone } from "@/lib/me";
import { ErrorNote } from "@/components/ErrorNote";

type StepDraft = {
  day: string;
  title: string;
  /** A member's id, `NEW_PERSON`, or empty for nobody yet. */
  assignee: string;
  prompt: string;
  guide: string;
  description: string;
  /** One checklist item per line. */
  checklist: string;
  /** Step 2.10: skills each task from this step carries. */
  skills: PickedSkill[];
  open: boolean;
};

const NEW_PERSON = "new";
const blankStep = (day = "1"): StepDraft => ({
  day,
  title: "",
  assignee: "",
  prompt: "",
  guide: "",
  description: "",
  checklist: "",
  skills: [],
  open: false,
});
const checklistLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
type Schedule = "once" | "repeat" | "playbook";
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
  const guides = useQuery(guidesQuery);
  const timeZone = useTeamTimeZone();
  const [zone] = useState(() => zoneLabel(timeZone, Date.now()));

  const [title, setTitle] = useState(template?.title ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(
    template?.steps.map((step) => ({
      day: String(step.dayOffset + 1),
      title: step.title,
      assignee: step.forNewPerson ? NEW_PERSON : (step.defaultAssigneeId ?? ""),
      prompt: step.promptId ?? "",
      guide: step.guideId ?? "",
      description: step.description ?? "",
      checklist: step.checklist.join("\n"),
      skills: step.skills,
      open: false,
    })) ?? [blankStep()],
  );
  const [schedule, setSchedule] = useState<Schedule>(
    template?.repeat ? "repeat" : template?.playbook ? "playbook" : "once",
  );
  const [weekday, setWeekday] = useState(template?.repeat?.weekday ?? 5);
  const [time, setTime] = useState(template?.repeat?.time ?? "18:00");
  const [role, setRole] = useState<(typeof PLAYBOOK_ROLES)[number]>(
    template?.playbook && template.playbook.role !== "owner" && template.playbook.role !== "guest"
      ? template.playbook.role
      : "member",
  );
  const [projectId, setProjectId] = useState(
    template?.repeat?.projectId ?? template?.playbook?.projectId ?? "",
  );
  const projects = me?.projects ?? [];
  const repeatProject = projectId || projects[0]?.id || "";
  // A project's own guide fits only that project's tasks.
  const guideChoices = (guides.data?.guides ?? []).filter(
    (guide) => guide.projectId === null || schedule === "once" || guide.projectId === repeatProject,
  );
  const checklistCount = steps.reduce(
    (sum, step) => sum + checklistLines(step.checklist).length,
    0,
  );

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
          description: step.description.trim() || null,
          checklist: checklistLines(step.checklist),
          defaultAssigneeId: step.assignee && step.assignee !== NEW_PERSON ? step.assignee : null,
          forNewPerson: step.assignee === NEW_PERSON,
          guideId: step.guide || null,
          promptId: step.prompt || null,
          skills: skillRefsOf(step.skills),
        })),
        repeat: schedule === "repeat" ? { weekday, time, projectId: repeatProject } : null,
        playbook: schedule === "playbook" ? { role, projectId: repeatProject } : null,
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
  const tooManyItems =
    checklistCount > MAX_TEMPLATE_CHECKLIST ||
    steps.some((step) => checklistLines(step.checklist).length > MAX_STEP_CHECKLIST);
  const ready =
    title.trim() &&
    !tooManyItems &&
    steps.every((step) => step.title.trim() && Number(step.day) >= 1);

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
                  <option value={NEW_PERSON}>The new person</option>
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
              <button
                type="button"
                aria-expanded={step.open}
                onClick={() => change(index, { open: !step.open })}
                className="flex min-h-11 cursor-pointer items-center text-left text-sm font-semibold text-muted-foreground"
              >
                {step.open ? "Hide details" : "Description, checklist, guide and skills"}
                {!step.open &&
                  (step.description ||
                    step.checklist.trim() ||
                    step.guide ||
                    step.skills.length > 0) &&
                  " · added"}
              </button>
              {step.open && (
                <div className="flex flex-col gap-2">
                  <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
                    Description
                    <textarea
                      rows={3}
                      maxLength={4000}
                      aria-label={`Step ${index + 1} description`}
                      value={step.description}
                      onChange={(e) => change(index, { description: e.target.value })}
                      className="min-h-[88px] rounded-md border border-border bg-card p-2 text-base text-foreground"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
                    Checklist, one item per line
                    <textarea
                      rows={3}
                      aria-label={`Step ${index + 1} checklist`}
                      value={step.checklist}
                      onChange={(e) => change(index, { checklist: e.target.value })}
                      className="min-h-[88px] rounded-md border border-border bg-card p-2 text-base text-foreground"
                    />
                  </label>
                  {checklistLines(step.checklist).length > MAX_STEP_CHECKLIST && (
                    <p role="alert" className="text-sm text-danger">
                      A step can have up to {MAX_STEP_CHECKLIST} checklist items.
                    </p>
                  )}
                  <select
                    aria-label={`Step ${index + 1} guide`}
                    value={step.guide}
                    onChange={(e) => change(index, { guide: e.target.value })}
                    className={field}
                  >
                    <option value="">No guide</option>
                    {guideChoices.map((guide) => (
                      <option key={guide.id} value={guide.id}>
                        {guide.projectName ? `${guide.title} (${guide.projectName})` : guide.title}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
                    Skills
                    <SkillPicker
                      label={`Step ${index + 1} skill`}
                      value={step.skills}
                      onChange={(skills) => change(index, { skills })}
                    />
                  </div>
                </div>
              )}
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

        <fieldset className="flex flex-col gap-2.5 rounded-md border border-border bg-card p-3">
          <legend className="sr-only">When it runs</legend>
          {(
            [
              ["once", "Use it when I choose"],
              ["repeat", "Repeat every week"],
              ["playbook", "Onboarding playbook for new people"],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-md"
            >
              {label}
              <input
                type="radio"
                name="schedule"
                value={value}
                checked={schedule === value}
                onChange={() => setSchedule(value)}
                className="size-[22px] flex-none accent-primary"
              />
            </label>
          ))}
          {schedule === "repeat" && (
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
                Due at ({zone})
                <input
                  type="time"
                  required
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className={field}
                />
              </label>
            </div>
          )}
          {schedule === "playbook" && (
            <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted-foreground">
              For people added as
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as (typeof PLAYBOOK_ROLES)[number])}
                className={field}
              >
                {PLAYBOOK_ROLES.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {schedule !== "once" && (
            <label className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-muted-foreground">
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
          )}
          <p className="text-sm text-muted-foreground">
            {schedule === "repeat" && "The tasks appear a day before they're due."}
            {schedule === "playbook" &&
              'Pick it when you add someone. Their tasks start the day they first sign in, and steps for "the new person" go to them.'}
            {schedule === "once" && "Steps move past a person's away days when it's used."}
          </p>
        </fieldset>

        {tooManyItems && checklistCount > MAX_TEMPLATE_CHECKLIST && (
          <p role="alert" className="text-sm text-danger">
            A template can have up to {MAX_TEMPLATE_CHECKLIST} checklist items in all.
          </p>
        )}

        {save.isError && (
          <ErrorNote
            error={save.error}
            fallback="That didn't save. Check your connection and try again."
          />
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
