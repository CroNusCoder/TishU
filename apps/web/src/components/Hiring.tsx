import {
  type AcceptApplicantRequest,
  acceptApplicantResponseSchema,
  type Applicant,
  applicantResponseSchema,
  APPLICANT_STATUS_LABELS,
  ApiError,
  applyResponseSchema,
  canManageRole,
  listApplicantsResponseSchema,
  listOpeningsResponseSchema,
  memberOptionsResponseSchema,
  MAX_OPENING_QUESTIONS,
  okResponseSchema,
  type Opening,
  openingResponseSchema,
  publicOpeningSchema,
  queryKeys,
  type Role,
  ROLES,
  type Trial,
  trialResponseSchema,
  TRIAL_DAYS,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { PublicFrame } from "@/components/Certificates";
import { ErrorNote } from "@/components/ErrorNote";
import { Markdown } from "@/components/Markdown";
import { ProjectPicker, RolePicker } from "@/components/Members";
import { ListSkeleton } from "@/components/Skeleton";
import { templatesQuery } from "@/components/Templates";
import { api } from "@/lib/api";
import { useMe, useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 5.12: hiring with trial tasks. Three screens: the admin's openings and applicants, the public application
// form, and the applicant's trial page, which reaches one task and its guide through a trial pass and nothing else.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const area = cn(field, "py-2 leading-normal");
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";
const danger =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-danger disabled:cursor-default disabled:opacity-60";

const openingsQuery = {
  queryKey: queryKeys.openings,
  queryFn: () => api.get(listOpeningsResponseSchema, "/api/hiring/openings"),
};

const applicantsQuery = (openingId: string) => ({
  queryKey: queryKeys.applicants(openingId),
  queryFn: () =>
    api.get(listApplicantsResponseSchema, `/api/hiring/openings/${openingId}/applicants`),
});

const jobUrl = (publicId: string) => `${window.location.origin}/jobs/${publicId}`;

const STATUS_TONE: Record<Applicant["status"], string> = {
  new: "bg-muted text-foreground",
  trial: "bg-warn-soft text-warn",
  accepted: "bg-ok-soft text-ok",
  declined: "bg-danger-soft text-danger",
};

const ERROR_TEXT: Record<string, string> = {
  too_many_openings: "You have 20 open openings. Close one before adding another.",
  trial_needs_project: "Pick a project for the trial task, or no trial.",
  no_trial_task: "This opening has no trial task. Edit it and pick a template first.",
  email_taken: "Someone in your team already uses this email.",
};
const errorText = (error: unknown) =>
  error instanceof ApiError ? ERROR_TEXT[error.code] : undefined;

/** `/admin/hiring`: openings on the left, the picked opening's applicants on the right. */
export function Hiring() {
  const list = useQuery(openingsQuery);
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const openings = list.data?.openings ?? [];
  const current = openings.find((o) => o.id === picked) ?? openings[0] ?? null;

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-bold tracking-[-0.02em]">Hiring</h1>
        {!adding && (
          <button type="button" className={primary} onClick={() => setAdding(true)}>
            New opening
          </button>
        )}
      </div>
      <p className="max-w-xl text-sm leading-normal text-muted-foreground">
        Each opening has a public page with an application form. You can send an applicant one trial
        task from a template: they sign in to see only that task and its guide, and you review it
        like any other. Applicants who don&apos;t join are deleted after 90 days.
      </p>
      {adding && (
        <OpeningForm
          onDone={(opening) => {
            setAdding(false);
            if (opening) setPicked(opening.id);
          }}
        />
      )}
      {list.isPending && <ListSkeleton className="max-w-xl" />}
      {list.isError && <ErrorNote error={list.error} fallback="We couldn't load your openings." />}
      {list.data && openings.length === 0 && !adding && (
        <p className="text-base text-muted-foreground">No openings yet.</p>
      )}
      {openings.length > 0 && (
        <div className="flex flex-col gap-[22px] lg:grid lg:grid-cols-[320px_1fr] lg:items-start lg:gap-6">
          <section className="flex flex-col gap-2.5" aria-label="Openings">
            <h2 className={sectionTitle}>Openings</h2>
            <ul className={card}>
              {openings.map((opening, index) => (
                <li key={opening.id} className={index > 0 ? "border-t border-muted" : ""}>
                  <button
                    type="button"
                    aria-pressed={current?.id === opening.id}
                    onClick={() => setPicked(opening.id)}
                    className={cn(
                      "flex min-h-[54px] w-full cursor-pointer flex-col justify-center gap-0.5 px-3.5 py-2.5 text-left",
                      current?.id === opening.id && "bg-accent",
                    )}
                  >
                    <span className="text-md font-semibold break-words">{opening.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {opening.open ? "Open" : "Closed"} · {opening.counts.new ?? 0} new ·{" "}
                      {opening.counts.trial ?? 0} on trial
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {current && <OpeningPanel key={current.id} opening={current} />}
        </div>
      )}
    </div>
  );
}

function OpeningForm({
  opening,
  onDone,
}: {
  opening?: Opening;
  onDone: (opening: Opening | null) => void;
}) {
  const queryClient = useQueryClient();
  const templates = useQuery(templatesQuery);
  const options = useQuery({
    queryKey: queryKeys.memberOptions,
    queryFn: () => api.get(memberOptionsResponseSchema, "/api/members/options"),
  });
  const [title, setTitle] = useState(opening?.title ?? "");
  const [descriptionMd, setDescription] = useState(opening?.descriptionMd ?? "");
  const [questions, setQuestions] = useState(opening?.questions.join("\n") ?? "");
  const [trialTemplateId, setTemplate] = useState(opening?.trialTemplateId ?? "");
  const [projectId, setProject] = useState(opening?.projectId ?? "");

  const save = useMutation({
    mutationFn: () => {
      const body = {
        title,
        descriptionMd,
        questions: questions
          .split("\n")
          .map((q) => q.trim())
          .filter(Boolean),
        trialTemplateId: trialTemplateId || null,
        projectId: trialTemplateId ? projectId || null : null,
      };
      return opening
        ? api.patch(openingResponseSchema, `/api/hiring/openings/${opening.id}`, body)
        : api.post(openingResponseSchema, "/api/hiring/openings", body);
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.openings });
      onDone(result.opening);
    },
  });

  return (
    <form
      className={cn(card, "max-w-xl gap-3 p-3.5")}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 className="text-lg font-bold">{opening ? "Edit opening" : "New opening"}</h2>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Title</span>
        <input
          required
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Description (shown on the public page)</span>
        <textarea
          rows={5}
          maxLength={5000}
          value={descriptionMd}
          onChange={(e) => setDescription(e.target.value)}
          className={area}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Questions, one per line (up to {MAX_OPENING_QUESTIONS})</span>
        <textarea
          rows={3}
          value={questions}
          onChange={(e) => setQuestions(e.target.value)}
          className={area}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Trial task (optional)</span>
        <select
          value={trialTemplateId}
          onChange={(e) => setTemplate(e.target.value)}
          className={field}
        >
          <option value="">No trial task</option>
          {(templates.data?.templates ?? []).map((template) => (
            <option key={template.id} value={template.id}>
              {template.title}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          The template&apos;s first step becomes the trial task, due {TRIAL_DAYS} days after you
          send it. The applicant sees that task and its guide only.
        </span>
      </label>
      {trialTemplateId && (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Project for the trial task</span>
          <select
            required
            value={projectId}
            onChange={(e) => setProject(e.target.value)}
            className={field}
          >
            <option value="">Pick a project</option>
            {(options.data?.projects ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {save.isError && (
        <ErrorNote
          error={save.error}
          fallback="Couldn't save the opening. Check the details and try again."
          text={errorText(save.error)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={save.isPending}>
          {opening ? "Save" : "Create opening"}
        </button>
        <button type="button" className={secondary} onClick={() => onDone(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function OpeningPanel({ opening }: { opening: Opening }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const applicants = useQuery(applicantsQuery(opening.id));
  const toggle = useMutation({
    mutationFn: () =>
      api.patch(openingResponseSchema, `/api/hiring/openings/${opening.id}`, {
        open: !opening.open,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.openings }),
  });

  if (editing) return <OpeningForm opening={opening} onDone={() => setEditing(false)} />;
  const list = applicants.data?.applicants ?? [];

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={opening.title}>
      <div className={cn(card, "gap-2.5 p-3.5")}>
        <h2 className="text-lg font-bold break-words">{opening.title}</h2>
        <p className="text-sm text-muted-foreground">
          {opening.trialTemplateTitle
            ? `Trial task: ${opening.trialTemplateTitle}, on ${opening.projectName ?? "a project"}`
            : "No trial task"}
        </p>
        {opening.open && (
          <span className="text-xs break-all text-muted-foreground">
            {jobUrl(opening.publicId)}
          </span>
        )}
        <div className="flex flex-wrap gap-2">
          {opening.open && (
            <button
              type="button"
              className={secondary}
              onClick={() => {
                void navigator.clipboard.writeText(jobUrl(opening.publicId)).then(() => {
                  setCopied(true);
                });
              }}
            >
              {copied ? "Link copied" : "Copy link"}
            </button>
          )}
          <button type="button" className={secondary} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button
            type="button"
            className={secondary}
            disabled={toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {opening.open ? "Close opening" : "Reopen"}
          </button>
        </div>
        {toggle.isError && <ErrorNote error={toggle.error} fallback="Couldn't change it." />}
      </div>
      <h3 className={sectionTitle}>Applicants</h3>
      {applicants.isPending && <ListSkeleton />}
      {applicants.isError && (
        <ErrorNote error={applicants.error} fallback="We couldn't load the applicants." />
      )}
      {applicants.data && list.length === 0 && (
        <p className="text-sm text-muted-foreground">Nobody has applied yet.</p>
      )}
      <ul className="flex flex-col gap-2.5">
        {list.map((applicant) => (
          <ApplicantCard key={applicant.id} applicant={applicant} opening={opening} />
        ))}
      </ul>
    </section>
  );
}

function ApplicantCard({ applicant, opening }: { applicant: Applicant; opening: Opening }) {
  const queryClient = useQueryClient();
  const timeZone = useTeamTimeZone();
  const [accepting, setAccepting] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.openings });
  };
  const act = useMutation({
    mutationFn: async (kind: "trial" | "decline" | "delete"): Promise<void> => {
      if (kind === "delete") {
        await api.delete(okResponseSchema, `/api/hiring/applicants/${applicant.id}`);
      } else {
        await api.post(
          applicantResponseSchema,
          `/api/hiring/applicants/${applicant.id}/${kind}`,
          {},
        );
      }
    },
    onSuccess: refresh,
  });

  return (
    <li data-testid="applicant" className={cn(card, "gap-2.5 p-3.5")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <b className="text-md font-semibold break-words">{applicant.name}</b>
          <span className="text-sm break-all text-muted-foreground">{applicant.email}</span>
        </div>
        <span
          className={cn("rounded-lg px-2.5 py-1 text-sm font-bold", STATUS_TONE[applicant.status])}
        >
          {APPLICANT_STATUS_LABELS[applicant.status]}
        </span>
      </div>
      {applicant.answers.length > 0 && (
        <dl className="flex flex-col gap-1.5 text-sm">
          {applicant.answers.map((a, i) => (
            <div key={i}>
              <dt className="font-semibold text-muted-foreground">{a.question}</dt>
              <dd className="leading-normal break-words whitespace-pre-wrap">{a.answer || "—"}</dd>
            </div>
          ))}
        </dl>
      )}
      {applicant.status === "trial" && applicant.trialTaskId && (
        <a href={`/tasks/${applicant.trialTaskId}`} className="text-sm font-semibold">
          Trial task: {applicant.trialTaskStatus ?? "open"} · review it there
        </a>
      )}
      {applicant.deleteAt !== null && (
        <span className="text-xs text-muted-foreground">
          Deleted on {zonedDay(applicant.deleteAt, timeZone)} unless they join.
        </span>
      )}
      {accepting ? (
        <AcceptForm applicant={applicant} onDone={() => setAccepting(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {applicant.status === "new" && opening.trialTemplateId && (
            <button
              type="button"
              className={primary}
              disabled={act.isPending}
              onClick={() => act.mutate("trial")}
            >
              Send trial
            </button>
          )}
          {(applicant.status === "new" || applicant.status === "trial") && (
            <>
              <button type="button" className={secondary} onClick={() => setAccepting(true)}>
                Accept
              </button>
              <button
                type="button"
                className={secondary}
                disabled={act.isPending}
                onClick={() => act.mutate("decline")}
              >
                Decline
              </button>
            </>
          )}
          {applicant.status !== "accepted" && (
            <button
              type="button"
              className={danger}
              disabled={act.isPending}
              onClick={() => {
                if (window.confirm(`Delete ${applicant.name}'s application now?`)) {
                  act.mutate("delete");
                }
              }}
            >
              Delete now
            </button>
          )}
        </div>
      )}
      {act.isError && (
        <ErrorNote error={act.error} fallback="That didn't work." text={errorText(act.error)} />
      )}
    </li>
  );
}

function AcceptForm({ applicant, onDone }: { applicant: Applicant; onDone: () => void }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const templates = useQuery(templatesQuery);
  const options = useQuery({
    queryKey: queryKeys.memberOptions,
    queryFn: () => api.get(memberOptionsResponseSchema, "/api/members/options"),
  });
  const yourRole: Role = me?.member.role ?? "admin";
  const allowed = ROLES.filter((role) => role !== "owner" && canManageRole(yourRole, role));
  const [role, setRole] = useState<Role>("member");
  const [picked, setPicked] = useState<string[]>([]);
  const [endsOn, setEndsOn] = useState("");
  const [playbookId, setPlaybookId] = useState("");
  const playbooks = (templates.data?.templates ?? []).filter(
    (template) => template.playbook?.role === role && template.playbook.projectId !== null,
  );

  const accept = useMutation({
    mutationFn: () => {
      const body: AcceptApplicantRequest = {
        role: role === "owner" ? "member" : role,
        projectIds: role === "admin" ? [] : picked,
        endsOn: endsOn || null,
        playbookId: playbooks.some((p) => p.id === playbookId) ? playbookId : null,
      };
      return api.post(
        acceptApplicantResponseSchema,
        `/api/hiring/applicants/${applicant.id}/accept`,
        body,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.openings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.members });
      onDone();
    },
  });

  return (
    <form
      className="flex flex-col gap-3 border-t border-muted pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        accept.mutate();
      }}
    >
      <p className="text-sm leading-normal">
        {applicant.name} becomes an invited member. They join when they sign in with{" "}
        {applicant.email}.
      </p>
      <RolePicker value={role} allowed={allowed} onChange={setRole} />
      {role !== "admin" && (
        <ProjectPicker
          projects={options.data?.projects ?? []}
          picked={picked}
          onChange={setPicked}
        />
      )}
      {playbooks.length > 0 && (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Start with playbook (optional)</span>
          <select
            value={playbookId}
            onChange={(e) => setPlaybookId(e.target.value)}
            className={field}
          >
            <option value="">No playbook</option>
            {playbooks.map((template) => (
              <option key={template.id} value={template.id}>
                {template.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Access ends (optional)</span>
        <input
          type="date"
          value={endsOn}
          onChange={(e) => setEndsOn(e.target.value)}
          className={field}
        />
      </label>
      {accept.isError && (
        <ErrorNote
          error={accept.error}
          fallback="Couldn't accept them. Check the details and try again."
          text={errorText(accept.error)}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={accept.isPending}>
          Accept as member
        </button>
        <button type="button" className={secondary} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** `/jobs/$publicId`, for anyone: the opening and its form. Kept out of search engines. */
export function JobPage({ publicId }: { publicId: string }) {
  const result = useQuery({
    queryKey: queryKeys.publicOpening(publicId),
    queryFn: () =>
      api.get(
        z.object({ opening: publicOpeningSchema }),
        `/api/public/openings/${encodeURIComponent(publicId)}`,
      ),
    retry: false,
  });
  const opening = result.data?.opening;
  return (
    <PublicFrame>
      <meta name="robots" content="noindex" />
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">Not open</h1>
          <p role="alert" className="text-base leading-normal">
            This opening isn&apos;t taking applications. It may have closed, or the link is
            incomplete.
          </p>
        </>
      )}
      {opening && (
        <>
          <title>{`${opening.title} · ${opening.teamName}`}</title>
          <header className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">{opening.teamName} is hiring</p>
            <h1 className="text-title font-bold tracking-[-0.02em] break-words">{opening.title}</h1>
          </header>
          {opening.descriptionMd && (
            <Markdown source={opening.descriptionMd} className="text-base leading-normal" />
          )}
          <ApplyForm
            publicId={publicId}
            questions={opening.questions}
            teamName={opening.teamName}
            retentionDays={opening.retentionDays}
            hasTrial={opening.hasTrial}
          />
        </>
      )}
    </PublicFrame>
  );
}

function ApplyForm({
  publicId,
  questions,
  teamName,
  retentionDays,
  hasTrial,
}: {
  publicId: string;
  questions: string[];
  teamName: string;
  retentionDays: number;
  hasTrial: boolean;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [answers, setAnswers] = useState<string[]>(questions.map(() => ""));
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const send = useMutation({
    mutationFn: () =>
      api.post(applyResponseSchema, `/api/public/openings/${encodeURIComponent(publicId)}/apply`, {
        name,
        email,
        answers,
        consent,
        website,
      }),
  });

  if (send.isSuccess) {
    return (
      <div role="status" data-testid="applied" className={cn(card, "gap-2 p-4")}>
        <h2 className="text-lg font-bold">Thanks, {name.split(" ")[0]}</h2>
        <p className="text-base leading-normal">
          {teamName} has your application. If they send you a trial task, it comes by email to{" "}
          {email}.
        </p>
      </div>
    );
  }

  return (
    <form
      className={cn(card, "gap-3 p-4")}
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate();
      }}
    >
      <h2 className="text-lg font-bold">Apply</h2>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Full name</span>
        <input
          required
          maxLength={80}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Email</span>
        <input
          required
          type="email"
          maxLength={254}
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={field}
        />
        {hasTrial && (
          <span className="text-xs text-muted-foreground">
            Use the address you sign in to Google or Microsoft with: a trial task may come here.
          </span>
        )}
      </label>
      {questions.map((question, i) => (
        <label key={i} className="flex flex-col gap-1.5">
          <span className={fieldLabel}>{question}</span>
          <textarea
            rows={3}
            maxLength={2000}
            value={answers[i] ?? ""}
            onChange={(e) => setAnswers((all) => all.map((a, j) => (j === i ? e.target.value : a)))}
            className={area}
          />
        </label>
      ))}
      {/* The honeypot: hidden from people and screen readers, filled by bots. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Website
          <input
            tabIndex={-1}
            autoComplete="off"
            name="website"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>
      <label className="flex min-h-11 items-start gap-3 text-sm leading-normal">
        <input
          type="checkbox"
          required
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 size-5 flex-none accent-[var(--button)]"
        />
        <span>
          {teamName} keeps what you send here to consider your application, and deletes it{" "}
          {retentionDays} days after you apply unless you join them.
        </span>
      </label>
      {send.isError && (
        <ErrorNote
          error={send.error}
          fallback="We couldn't send your application. Check the details and try again."
          text={
            send.error instanceof ApiError && send.error.status === 429
              ? "Too many applications just now. Try again in an hour."
              : undefined
          }
        />
      )}
      <button type="submit" className={primary} disabled={send.isPending}>
        Send application
      </button>
    </form>
  );
}

const trialQuery = {
  queryKey: queryKeys.trial,
  queryFn: async () => {
    try {
      return await api.get(trialResponseSchema, "/api/trial");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  retry: false,
};

/** `/trial`: what a trial pass reaches. One task per application, its checklist and guide, and the hand-in form. */
export function TrialPage() {
  const queryClient = useQueryClient();
  const result = useQuery(trialQuery);
  const signOut = useMutation({
    mutationFn: () => api.post(okResponseSchema, "/api/trial/signout", {}),
    onSuccess: () => queryClient.setQueryData(queryKeys.trial, null),
  });
  return (
    <PublicFrame>
      <meta name="robots" content="noindex" />
      <title>Your trial task · TishU</title>
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <ErrorNote error={result.error} fallback="We couldn't load your trial task." />
      )}
      {result.data === null && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">Your trial task</h1>
          <p className="text-base leading-normal">
            Sign in with the email address you applied with to see the task a team sent you.
          </p>
          <a href="/signin?returnTo=%2Ftrial" className={primary}>
            Sign in
          </a>
        </>
      )}
      {result.data && (
        <>
          <header className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">Signed in as {result.data.name}</p>
            <h1 className="text-title font-bold tracking-[-0.02em]">Your trial task</h1>
          </header>
          {result.data.trials.length === 0 && (
            <p className="text-base leading-normal">
              No trial task is open for you right now. If a team sent you one, it may have finished.
            </p>
          )}
          {result.data.trials.map((trial) => (
            <TrialCard key={trial.applicantId} trial={trial} />
          ))}
          <button
            type="button"
            className={secondary}
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            Sign out
          </button>
        </>
      )}
    </PublicFrame>
  );
}

const TRIAL_STATUS: Record<string, string> = {
  todo: "Not handed in yet",
  doing: "Not handed in yet",
  submitted: "Handed in. Waiting for their review.",
  changes_requested: "They asked for changes",
  done: "Approved",
};

function TrialCard({ trial }: { trial: Trial }) {
  const { task } = trial;
  return (
    <article data-testid="trial" className={cn(card, "gap-3 p-4")}>
      <p className="text-sm text-muted-foreground">
        {trial.teamName} · {trial.openingTitle}
      </p>
      <h2 className="text-lg font-bold break-words">{task.title}</h2>
      <p className="text-sm font-semibold">
        {TRIAL_STATUS[task.status] ?? task.status}
        {task.dueAt !== null && trial.canSubmit && (
          <span className="font-normal text-muted-foreground">
            {" "}
            · due {new Date(task.dueAt).toLocaleDateString()}
          </span>
        )}
      </p>
      {task.details && <Markdown source={task.details} className="text-base leading-normal" />}
      {task.checklist.length > 0 && (
        <Block title="Checklist">
          <ul className="list-disc pl-5 text-base leading-normal">
            {task.checklist.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </Block>
      )}
      {task.doneExampleMd && (
        <Block title="What done looks like">
          <Markdown source={task.doneExampleMd} className="text-base leading-normal" />
        </Block>
      )}
      {trial.guides.map((guide, i) => (
        <Block key={i} title={`Guide: ${guide.title}`}>
          <Markdown source={guide.bodyMd} className="text-base leading-normal" />
        </Block>
      ))}
      {trial.rounds.length > 0 && (
        <Block title="Your hand-ins">
          <ol className="flex flex-col gap-2.5">
            {trial.rounds.map((round) => (
              <li key={round.round} className="flex flex-col gap-1 border-l-2 border-border pl-3">
                <span className="text-sm font-semibold">Round {round.round}</span>
                {round.note && (
                  <p className="text-sm leading-normal whitespace-pre-wrap">{round.note}</p>
                )}
                {round.links.map((link) => (
                  <span key={link} className="text-sm break-all">
                    {link}
                  </span>
                ))}
                {round.decision && (
                  <span className="text-sm">
                    <b>{round.decision === "approved" ? "Approved" : "Changes asked"}</b>
                    {round.reviewNote && `: ${round.reviewNote}`}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </Block>
      )}
      {trial.canSubmit && <TrialSubmitForm applicantId={trial.applicantId} />}
    </article>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-muted pt-3">
      <h3 className={sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

function TrialSubmitForm({ applicantId }: { applicantId: string }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [links, setLinks] = useState("");
  const send = useMutation({
    mutationFn: () =>
      api.post(z.object({ round: z.number() }), `/api/trial/${applicantId}/submit`, {
        note,
        links: links
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      setNote("");
      setLinks("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.trial });
    },
  });
  return (
    <form
      className="flex flex-col gap-3 border-t border-muted pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate();
      }}
    >
      <h3 className={sectionTitle}>Hand it in</h3>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Note</span>
        <textarea
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={area}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Links, one per line (a doc, a design, a repo)</span>
        <textarea
          rows={2}
          value={links}
          onChange={(e) => setLinks(e.target.value)}
          className={area}
        />
      </label>
      {send.isError && (
        <ErrorNote
          error={send.error}
          fallback="We couldn't hand it in. Add a note or a link and try again."
        />
      )}
      <button
        type="submit"
        className={primary}
        disabled={send.isPending || (!note.trim() && !links.trim())}
      >
        Hand in
      </button>
    </form>
  );
}
