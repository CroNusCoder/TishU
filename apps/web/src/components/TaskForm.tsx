import {
  addDays,
  ApiError,
  awayOn,
  type Capture,
  awayUntil,
  can,
  createTaskResponseSchema,
  nextWeekday,
  MAX_TASK_GUIDES,
  okResponseSchema,
  projectPeopleResponseSchema,
  setTaskGuidesResponseSchema,
  setTaskSkillsResponseSchema,
  queryKeys,
  TASK_PRIORITIES,
  type TaskDetail,
  type TaskDraft,
  type TaskDraftField,
  type TaskPriority,
  type UpdateTaskRequest,
  zonedDateTime,
  zonedDay,
  zonedInputValues,
  zoneLabel,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { SentenceDraft } from "@/components/SentenceDraft";
import { draftChanges, useAiAvailable } from "@/lib/ai";
import { CalendarIcon, ClockIcon, CloseIcon, GuideIcon, PromptFileIcon } from "@/components/icons";
import { promptsQuery } from "@/components/Prompts";
import { AssigneeSuggestions, SkillPicker } from "@/components/Skills";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { type PickedSkill, sameSkills, skillRefsOf } from "@/lib/skills";
import { awayUntilLine } from "@/lib/calendar";
import { guidesQuery } from "@/lib/guides";
import { actorOf, managesTeam, useMe, useTeamTimeZone } from "@/lib/me";
import { invalidateTask } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
};
const DEFAULT_TIME = "21:00";
const notifyRow =
  "flex min-h-12 cursor-pointer items-center justify-between gap-3 px-3.5 text-md [&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted";
const notifyBox = "size-[22px] flex-none accent-primary";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const dateBox =
  "focus-box flex h-12 min-w-0 items-center gap-2 rounded-md border border-border bg-card px-3 text-muted-foreground";
const unsureNote = "text-sm text-warn";
const UNSURE_TEXT = "The AI wasn't sure. Check this.";
const MAX_CHECKLIST = 100;
const dateInput =
  "w-full min-w-0 bg-transparent text-md font-medium text-foreground outline-none [color-scheme:inherit]";

/** The task saved but its guides didn't, so the message can say which part to redo. */
class GuidesNotSaved extends Error {}

function errorMessage(error: unknown) {
  if (error instanceof GuidesNotSaved) {
    return "The task saved, but its guides didn't. One may have been archived. Pick them again.";
  }
  if (error instanceof ApiError && error.status === 403) {
    return "You can't assign tasks to other people. Ask an admin.";
  }
  if (error instanceof ApiError && error.status === 400) {
    return "That person can't see this project. Pick someone else.";
  }
  return "That didn't save. Check your connection and try again.";
}

/** New task, and Edit task when given a task. */
export function TaskForm({
  task,
  promptId,
  initialProjectId,
  capture,
  sentence,
}: {
  task?: TaskDetail;
  promptId?: string | undefined;
  initialProjectId?: string | undefined;
  /** Step 3.09: a draft from Captured. Its title and notes start the form; its pictures move to the task. */
  capture?: Capture | undefined;
  /** Step 4.02: a sentence to fill the form from straight away, as from "Make it a task" in the capture box. */
  sentence?: string | undefined;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const myId = me?.member.id ?? "";
  // Deadlines are typed in the team's timezone, whatever zone this device is in.
  const timeZone = useTeamTimeZone();
  const existing = task?.dueAt ? zonedInputValues(task.dueAt, timeZone) : null;

  const [title, setTitle] = useState(task?.title ?? capture?.title ?? "");
  const [details, setDetails] = useState(task?.details ?? capture?.details ?? "");
  const [doneExample, setDoneExample] = useState(task?.doneExample ?? "");
  // `undefined` until someone chooses: a new task is reviewed by whoever creates it.
  const [chosenReviewer, setChosenReviewer] = useState<string | null | undefined>(
    task ? task.reviewerId : undefined,
  );
  const [projectId, setProjectId] = useState(task?.projectId ?? initialProjectId ?? "");
  const [assigneeId, setAssigneeId] = useState<string | null>(task ? task.assigneeId : myId);
  const [day, setDay] = useState(existing?.day ?? "");
  const [time, setTime] = useState(existing?.time ?? DEFAULT_TIME);
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "normal");
  const [today] = useState(() => zonedDay(Date.now(), timeZone));
  const [notifyAssignee, setNotifyAssignee] = useState(true);
  const [remindBefore, setRemindBefore] = useState(task?.remindBefore ?? true);
  const [remindAtDeadline, setRemindAtDeadline] = useState(task?.remindAtDeadline ?? true);
  const prompts = useQuery(promptsQuery);
  // `undefined` until someone chooses, so "Assign as task" can preselect once the list has loaded.
  const [chosenVersion, setChosenVersion] = useState<string | null | undefined>(
    task ? task.promptVersionId : undefined,
  );
  const [pickingPrompt, setPickingPrompt] = useState(false);
  // Step 1.12: guides picked for this task. None means the project's guide shows, if it has one.
  const guides = useQuery(guidesQuery);
  const [guideIds, setGuideIds] = useState<string[]>(task?.guideIds ?? []);
  const [pickingGuides, setPickingGuides] = useState(false);
  // Step 2.10: skills picked from the team's list or typed in.
  const [skills, setSkills] = useState<PickedSkill[]>(task?.skills ?? []);
  // Step 4.02: a sentence can fill this form in. Fields the AI wasn't sure of are marked until someone changes them.
  const aiAvailable = useAiAvailable(!task);
  const [unsure, setUnsure] = useState<ReadonlySet<TaskDraftField>>(new Set());
  const [checklist, setChecklist] = useState<string[]>([]);
  const settle = (field: TaskDraftField) =>
    setUnsure((fields) => {
      if (!fields.has(field)) return fields;
      const left = new Set(fields);
      left.delete(field);
      return left;
    });
  const guideTitle = (id: string) =>
    guides.data?.guides.find((g) => g.id === id)?.title ??
    task?.guides.find((g) => g.id === id)?.title ??
    "Guide";
  const toggleGuide = (id: string) =>
    setGuideIds((ids) =>
      ids.includes(id)
        ? ids.filter((other) => other !== id)
        : ids.length < MAX_TASK_GUIDES
          ? [...ids, id]
          : ids,
    );
  const promptVersionId =
    chosenVersion !== undefined
      ? chosenVersion
      : (prompts.data?.prompts.find((p) => p.id === promptId)?.currentVersionId ?? null);
  const chosenPrompt = prompts.data?.prompts.find((p) => p.currentVersionId === promptVersionId);
  // "Assign as task" right after an edit or restore: wait for the fresh list, or the task gets the old version. Only
  // the first fetch on this screen counts: a later background refetch mustn't swallow a press of "Assign task".
  const promptLoading =
    promptId !== undefined && chosenVersion === undefined && !prompts.isFetchedAfterMount;

  const actor = actorOf(me);
  // A new task goes where the table lets you make one: a lead's own branches, anywhere you can see for others.
  const projects = (me?.projects ?? []).filter(
    (project) =>
      task !== undefined ||
      (actor !== null &&
        can(actor, "create_task", { projectId: project.id, assigneeId: actor.id })),
  );
  const chosenProject = projects.some((project) => project.id === projectId)
    ? projectId
    : (projects[0]?.id ?? "");
  const people = useQuery({
    queryKey: queryKeys.projectPeople(chosenProject),
    enabled: chosenProject !== "",
    queryFn: () => api.get(projectPeopleResponseSchema, `/api/projects/${chosenProject}/people`),
  });

  const canAssign =
    actor !== null && can(actor, "create_task", { projectId: chosenProject, assigneeId: null });
  const canTagSkills = actor !== null && can(actor, "tag_skills");
  const applyDraft = (draft: TaskDraft) => {
    const changes = draftChanges(draft);
    setTitle(changes.title);
    if (changes.assigneeId !== undefined) setAssigneeId(changes.assigneeId);
    if (changes.projectId !== undefined) setProjectId(changes.projectId);
    setDay(changes.day);
    if (changes.time !== undefined) setTime(changes.time);
    if (changes.priority !== undefined) setPriority(changes.priority);
    if (changes.skills !== undefined && canTagSkills) setSkills(changes.skills);
    setChecklist(changes.checklist);
    setUnsure(changes.unsure);
  };
  const checklistLabels = checklist.map((item) => item.trim()).filter(Boolean);
  const others = (people.data?.people ?? []).filter((p) => p.id !== myId);
  // Someone who can't see the newly chosen project can't keep the task.
  const assigneeVisible =
    assigneeId === null ||
    assigneeId === myId ||
    !people.data ||
    others.some((p) => p.id === assigneeId);
  const assignee = assigneeVisible ? assigneeId : null;
  const assigneeName =
    assignee === myId ? "you" : (others.find((p) => p.id === assignee)?.name ?? null);
  // Away days (step 2.08): "away until" on the picker, and a warning when the deadline falls on one. A warning only,
  // because plans change; the person giving the task decides.
  const awayOf = (id: string | null) =>
    people.data?.people.find((person) => person.id === id)?.away ?? [];
  const awayUntilFor = (id: string) => awayUntil(awayOf(id), today);
  const dueAway = assignee !== null && day !== "" && awayOn(awayOf(assignee), day) !== undefined;
  const reviewerChoice = chosenReviewer === undefined ? myId || null : chosenReviewer;
  const reviewerVisible =
    reviewerChoice === null ||
    reviewerChoice === myId ||
    !people.data ||
    others.some((p) => p.id === reviewerChoice);
  // Someone who can't see the chosen project can't review it; the task falls back to its creator.
  const reviewer = reviewerVisible ? reviewerChoice : myId || null;

  const quickPicks = [
    { label: "Today 9 PM", day: today },
    { label: "Tomorrow", day: addDays(today, 1) },
    { label: "Monday", day: nextWeekday(today, 1) },
    { label: "In a week", day: addDays(today, 7) },
  ];

  const dueAt = day ? zonedDateTime(day, time || DEFAULT_TIME, timeZone) : null;
  const zone = zoneLabel(timeZone, dueAt ?? zonedDateTime(today, DEFAULT_TIME, timeZone));

  const save = useMutation({
    mutationFn: async () => {
      if (!task) {
        const made = await api.post(createTaskResponseSchema, "/api/tasks", {
          projectId: chosenProject,
          title,
          details: details.trim() || null,
          doneExample: doneExample.trim() || null,
          assigneeId: assignee,
          reviewerId: reviewer,
          priority,
          dueAt,
          promptVersionId,
          guideIds,
          ...(skills.length > 0 ? { skills: skillRefsOf(skills) } : {}),
          ...(checklistLabels.length > 0 ? { checklist: checklistLabels } : {}),
          notifyAssignee,
          remindBefore,
          remindAtDeadline,
          ...(capture ? { captureId: capture.id } : {}),
        });
        return made.id;
      }
      // Only what changed, so someone can edit a task without being allowed to reassign it.
      const change: UpdateTaskRequest = {};
      if (title.trim() !== task.title) change.title = title;
      if ((details.trim() || null) !== task.details) change.details = details.trim() || null;
      if ((doneExample.trim() || null) !== task.doneExample) {
        change.doneExample = doneExample.trim() || null;
      }
      if (reviewer !== task.reviewerId) change.reviewerId = reviewer;
      if (chosenProject !== task.projectId) change.projectId = chosenProject;
      if (assignee !== task.assigneeId) change.assigneeId = assignee;
      if (priority !== task.priority) change.priority = priority;
      if (dueAt !== task.dueAt) change.dueAt = dueAt;
      if (promptVersionId !== task.promptVersionId) change.promptVersionId = promptVersionId;
      if (remindBefore !== task.remindBefore) change.remindBefore = remindBefore;
      if (remindAtDeadline !== task.remindAtDeadline) change.remindAtDeadline = remindAtDeadline;
      if (Object.keys(change).length > 0) {
        await api.patch(okResponseSchema, `/api/tasks/${task.id}`, change);
      }
      const sameGuides =
        guideIds.length === task.guideIds.length &&
        guideIds.every((id) => task.guideIds.includes(id));
      if (!sameGuides) {
        await api
          .put(setTaskGuidesResponseSchema, `/api/tasks/${task.id}/guides`, { guideIds })
          .catch((error: unknown) => {
            throw error instanceof ApiError && error.status === 400 ? new GuidesNotSaved() : error;
          });
      }
      if (!sameSkills(skills, task.skills)) {
        await api.put(setTaskSkillsResponseSchema, `/api/tasks/${task.id}/skills`, {
          skills: skillRefsOf(skills),
        });
      }
      return task.id;
    },
    onSuccess: async (id) => {
      await invalidateTask(queryClient, id);
      if (skills.some((skill) => !skill.id)) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.skills });
      }
      if (capture) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.captures });
        // From Captured, the new task is what they'll want to look at, files and all.
        await navigate({ to: "/tasks/$id", params: { id } });
        return;
      }
      await navigate(task ? { to: "/tasks/$id", params: { id } } : { to: "/tasks" });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() && chosenProject && !promptLoading) save.mutate();
  };

  return (
    <form onSubmit={submit} className="mx-auto flex h-full w-full max-w-2xl flex-col bg-background">
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to={task ? "/tasks/$id" : capture ? "/" : "/tasks"}
          {...(task ? { params: { id: task.id } } : {})}
          className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
        >
          Cancel
        </Link>
        <h1 className="text-[17px] font-bold">{task ? "Edit task" : "New task"}</h1>
        {!task && canAssign ? (
          <Link
            to="/templates"
            className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
          >
            Templates
          </Link>
        ) : (
          // Holds the title in the middle.
          <span className="w-[66px]" />
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-5">
        {capture && (
          <p className="rounded-md bg-muted px-3.5 py-2.5 text-sm text-secondary-foreground">
            From Captured.{" "}
            {capture.files.length === 1
              ? "Its picture moves to this task, where everyone on the project can see it."
              : capture.files.length > 1
                ? `Its ${capture.files.length} pictures move to this task, where everyone on the project can see them.`
                : "Once it's a task, everyone on the project can see it."}{" "}
            The draft goes from Captured.
          </p>
        )}
        {!task && aiAvailable && (
          <SentenceDraft
            initialSentence={sentence ?? capture?.title ?? ""}
            autorun={sentence !== undefined}
            onDraft={applyDraft}
          />
        )}
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Task</span>
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-12 rounded-md border border-border bg-card px-3.5 text-[16px] font-medium text-foreground"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Details (optional)</span>
          <textarea
            maxLength={10_000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            className="min-h-[70px] resize-y rounded-md border border-border bg-card px-3.5 py-3 text-md text-foreground"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>What done looks like (optional)</span>
          <textarea
            maxLength={10_000}
            value={doneExample}
            placeholder="A short example of finished work, so there's no guessing"
            onChange={(e) => setDoneExample(e.target.value)}
            className="min-h-[70px] resize-y rounded-md border border-border bg-card px-3.5 py-3 text-md text-foreground placeholder:text-muted-foreground"
          />
          <span className="text-xs text-muted-foreground">
            Both boxes take Markdown: **bold**, - lists, [links](https://…).
          </span>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Project</span>
          <select
            required
            value={chosenProject}
            onChange={(e) => {
              setProjectId(e.target.value);
              settle("project");
            }}
            className="h-12 cursor-pointer rounded-md border border-border bg-card px-3 text-md font-medium text-foreground"
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          {unsure.has("project") && <span className={unsureNote}>{UNSURE_TEXT}</span>}
          {projects.length === 0 && !managesTeam(me) && (
            <span className="text-sm text-muted-foreground">
              You aren&apos;t on any projects yet. Ask an admin to add you.
            </span>
          )}
        </label>
        {projects.length === 0 && managesTeam(me) && (
          <Link
            to="/admin/projects"
            className="flex min-h-11 items-center justify-center rounded-md border border-border bg-card text-base font-semibold text-foreground no-underline hover:text-foreground"
          >
            Create a project first
          </Link>
        )}

        {canTagSkills && (
          <div className="flex flex-col gap-2">
            <span className={fieldLabel}>Skills</span>
            <SkillPicker
              value={skills}
              onChange={(picked) => {
                setSkills(picked);
                settle("skills");
              }}
            />
            {unsure.has("skills") && <p className={unsureNote}>{UNSURE_TEXT}</p>}
          </div>
        )}

        <fieldset className="flex flex-col gap-2">
          <legend className={cn(fieldLabel, "mb-2")}>Assign to</legend>
          <div className="flex flex-wrap gap-2">
            {[...(canAssign ? others : []), ...(myId ? [{ id: myId, name: "Me" }] : [])].map(
              (person) => {
                const on = assignee === person.id;
                return (
                  <button
                    key={person.id}
                    type="button"
                    aria-pressed={on}
                    // An intern with no assignee is treated as themselves, so "nobody" isn't offered to them.
                    onClick={() => {
                      setAssigneeId(on && canAssign ? null : person.id);
                      settle("assignee");
                    }}
                    className={cn(
                      "flex h-11 cursor-pointer items-center gap-2 rounded-sm pr-3.5 pl-1.5 text-base font-semibold text-foreground",
                      on ? "border-2 border-primary bg-accent" : "border border-border bg-card",
                    )}
                  >
                    <Avatar
                      name={person.name}
                      size={32}
                      className={cn("rounded-xl", on && "bg-primary text-primary-foreground")}
                    />
                    <span className="flex flex-col items-start leading-tight">
                      {person.name}
                      {awayUntilFor(person.id) && (
                        <span data-testid="assignee-away" className="text-xs font-medium text-warn">
                          {awayUntilLine(awayUntilFor(person.id) ?? "")}
                        </span>
                      )}
                    </span>
                  </button>
                );
              },
            )}
          </div>
          {canAssign && (
            <AssigneeSuggestions
              projectId={chosenProject}
              skills={skills}
              dueAt={dueAt}
              chosen={assignee}
              onPick={(id) => {
                setAssigneeId(id);
                settle("assignee");
              }}
            />
          )}
          {unsure.has("assignee") && <p className={unsureNote}>{UNSURE_TEXT}</p>}
        </fieldset>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Reviewer</span>
          <select
            value={reviewer ?? ""}
            onChange={(e) => setChosenReviewer(e.target.value || null)}
            className="h-12 cursor-pointer rounded-md border border-border bg-card px-3 text-md font-medium text-foreground"
          >
            {myId && <option value={myId}>Me</option>}
            {others.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
            <option value="">Nobody</option>
          </select>
        </label>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Deadline ({zone})</span>
          <div className="grid grid-cols-2 gap-2.5">
            <label className={dateBox}>
              <CalendarIcon size={18} />
              <span className="sr-only">Date</span>
              <input
                type="date"
                value={day}
                onChange={(e) => {
                  setDay(e.target.value);
                  settle("due");
                }}
                className={dateInput}
              />
            </label>
            <label className={dateBox}>
              <ClockIcon size={18} />
              <span className="sr-only">Time</span>
              <input
                type="time"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                  settle("due");
                }}
                className={dateInput}
              />
            </label>
          </div>
          {unsure.has("due") && <p className={unsureNote}>{UNSURE_TEXT}</p>}
          {dueAway && (
            <p
              role="status"
              data-testid="away-warning"
              className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn"
            >
              {assignee === myId ? "You're" : `${assigneeName ?? "They"} is`} away that day (
              {awayUntilLine(awayUntil(awayOf(assignee), day) ?? day).toLowerCase()}). You can still
              save it.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {quickPicks.map((pick) => {
              const on = day === pick.day && time === DEFAULT_TIME;
              return (
                <button
                  key={pick.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setDay(pick.day);
                    setTime(DEFAULT_TIME);
                    settle("due");
                  }}
                  className={cn(
                    "min-h-11 cursor-pointer rounded-sm px-3 text-sm",
                    on
                      ? "bg-accent font-semibold text-link"
                      : "border border-border bg-card font-medium text-foreground",
                  )}
                >
                  {pick.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Prompt to use</span>
          <div className="flex items-center gap-3 rounded-md border border-border bg-card px-3.5 py-3">
            <span className="flex size-9 flex-none items-center justify-center rounded-sm bg-accent text-link">
              <PromptFileIcon size={18} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-md font-semibold">
                {promptVersionId
                  ? (chosenPrompt?.title ?? task?.promptTitle ?? "Prompt")
                  : "No prompt"}
              </span>
              {promptVersionId && (
                <span className="text-xs text-muted-foreground">
                  v{chosenPrompt?.currentVersion ?? task?.promptVersion}
                  {chosenPrompt?.tag ? ` · ${chosenPrompt.tag}` : ""}
                </span>
              )}
            </div>
            <button
              type="button"
              aria-expanded={pickingPrompt}
              onClick={() => setPickingPrompt(!pickingPrompt)}
              className="min-h-11 flex-none cursor-pointer px-2 text-base font-semibold text-link"
            >
              {promptVersionId ? "Change" : "Choose"}
            </button>
          </div>
          {pickingPrompt && (
            <div
              aria-label="Choose a prompt"
              role="group"
              className="flex max-h-[240px] flex-col overflow-y-auto rounded-md border border-border bg-card p-1"
            >
              <button
                type="button"
                onClick={() => {
                  setChosenVersion(null);
                  setPickingPrompt(false);
                }}
                className="min-h-11 cursor-pointer rounded-sm px-2.5 text-left text-base text-muted-foreground hover:bg-muted"
              >
                No prompt
              </button>
              {prompts.data?.prompts.map((prompt) => (
                <button
                  key={prompt.id}
                  type="button"
                  onClick={() => {
                    setChosenVersion(prompt.currentVersionId);
                    setPickingPrompt(false);
                  }}
                  className="min-h-11 cursor-pointer rounded-sm px-2.5 text-left text-base text-foreground hover:bg-muted"
                >
                  {prompt.title}
                </button>
              ))}
              {prompts.data?.prompts.length === 0 && (
                <p className="px-2.5 py-2 text-sm text-muted-foreground">No prompts yet.</p>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Guides</span>
          <div className="flex items-center gap-3 rounded-md border border-border bg-card px-3.5 py-3">
            <span className="flex size-9 flex-none items-center justify-center rounded-sm bg-accent text-link">
              <GuideIcon size={18} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span data-testid="picked-guides" className="text-md font-semibold break-words">
                {guideIds.length === 0
                  ? "The project's guide"
                  : guideIds.map(guideTitle).join(", ")}
              </span>
              <span className="text-xs text-muted-foreground">
                {guideIds.length === 0
                  ? "Shows its project's guide, or the nearest one above it"
                  : guideIds.length === 1
                    ? "1 guide picked"
                    : `${guideIds.length} guides picked`}
              </span>
            </div>
            <button
              type="button"
              aria-expanded={pickingGuides}
              onClick={() => setPickingGuides(!pickingGuides)}
              className="min-h-11 flex-none cursor-pointer px-2 text-base font-semibold text-link"
            >
              {pickingGuides ? "Done" : guideIds.length > 0 ? "Change" : "Pick"}
            </button>
          </div>
          {pickingGuides && (
            <fieldset className="flex max-h-[280px] flex-col overflow-y-auto rounded-md border border-border bg-card p-1">
              <legend className="sr-only">Pick guides, up to {MAX_TASK_GUIDES}</legend>
              {guides.isPending && (
                <p className="px-2.5 py-2 text-sm text-muted-foreground">Loading guides…</p>
              )}
              {guides.isError && (
                <ErrorNote
                  error={guides.error}
                  fallback="Couldn't load guides."
                  className="px-2.5 py-2"
                />
              )}
              {/* Picked by someone else from a project you can't open: shown so you can keep or drop it. */}
              {guideIds
                .filter((id) => guides.data && !guides.data.guides.some((g) => g.id === id))
                .map((id) => (
                  <label
                    key={id}
                    className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      checked
                      onChange={() => toggleGuide(id)}
                      className={notifyBox}
                    />
                    <span className="min-w-0 flex-1 text-base">{guideTitle(id)}</span>
                  </label>
                ))}
              {guides.data?.guides.map((guide) => {
                const on = guideIds.includes(guide.id);
                return (
                  <label
                    key={guide.id}
                    className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 hover:bg-muted"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && guideIds.length >= MAX_TASK_GUIDES}
                      onChange={() => toggleGuide(guide.id)}
                      className={notifyBox}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-base break-words">{guide.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {guide.projectName ?? "Whole team"}
                      </span>
                    </span>
                  </label>
                );
              })}
              {guides.data?.guides.length === 0 && (
                <p className="px-2.5 py-2 text-sm text-muted-foreground">
                  No guides yet. Add them in Library › Guides.
                </p>
              )}
            </fieldset>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Priority</span>
          <div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-card p-1">
            {TASK_PRIORITIES.map((level) => {
              const on = priority === level;
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setPriority(level);
                    settle("priority");
                  }}
                  className={cn(
                    "min-h-11 cursor-pointer rounded-sm text-base font-semibold",
                    on
                      ? level === "high"
                        ? "bg-danger-soft text-danger"
                        : "bg-accent text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {PRIORITY_LABELS[level]}
                </button>
              );
            })}
          </div>
        </div>

        {unsure.has("priority") && <p className={cn(unsureNote, "-mt-3")}>{UNSURE_TEXT}</p>}

        {!task && checklist.length > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className={cn(fieldLabel, "mb-2")}>Checklist</legend>
            {checklist.map((item, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  aria-label={`Checklist item ${index + 1}`}
                  maxLength={200}
                  value={item}
                  onChange={(e) =>
                    setChecklist((items) =>
                      items.map((other, at) => (at === index ? e.target.value : other)),
                    )
                  }
                  className="h-11 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-md text-foreground"
                />
                <button
                  type="button"
                  aria-label={`Remove checklist item ${index + 1}`}
                  onClick={() => setChecklist((items) => items.filter((_, at) => at !== index))}
                  className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
                >
                  <CloseIcon size={18} />
                </button>
              </div>
            ))}
            {checklist.length < MAX_CHECKLIST && (
              <button
                type="button"
                onClick={() => setChecklist((items) => [...items, ""])}
                className="min-h-11 cursor-pointer self-start px-1 text-base font-semibold text-link"
              >
                Add an item
              </button>
            )}
          </fieldset>
        )}

        {assigneeName && (
          <div className="flex flex-col gap-2">
            <span className={fieldLabel}>Notify {assigneeName} in TishU</span>
            <div className="flex flex-col rounded-md border border-border bg-card">
              {!task && (
                <label className={notifyRow}>
                  When assigned
                  <input
                    type="checkbox"
                    checked={notifyAssignee}
                    onChange={(e) => setNotifyAssignee(e.target.checked)}
                    className={notifyBox}
                  />
                </label>
              )}
              <label className={notifyRow}>
                3 hours before deadline
                <input
                  type="checkbox"
                  checked={remindBefore}
                  onChange={(e) => setRemindBefore(e.target.checked)}
                  className={notifyBox}
                />
              </label>
              <label className={notifyRow}>
                If still not done at deadline
                <input
                  type="checkbox"
                  checked={remindAtDeadline}
                  onChange={(e) => setRemindAtDeadline(e.target.checked)}
                  className={notifyBox}
                />
              </label>
            </div>
          </div>
        )}
        {save.isError && (
          <ErrorNote error={save.error} fallback="" text={errorMessage(save.error)} />
        )}
      </div>

      <div className="border-t border-border bg-background px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="submit"
          disabled={save.isPending || promptLoading || !title.trim() || !chosenProject}
          className="h-[52px] w-full cursor-pointer rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
        >
          {task ? "Save changes" : "Assign task"}
        </button>
      </div>
    </form>
  );
}
