import {
  onlyOneOwner,
  ApiError,
  canManageRole,
  formatZonedDateTime,
  formatZonedDay,
  inviteMessage,
  listMembersResponseSchema,
  memberOptionsResponseSchema,
  memberResponseSchema,
  type MemberSummary,
  queryKeys,
  type Role,
  ROLE_LABELS,
  ROLES,
  resendInviteResponseSchema,
  teamHealthResponseSchema,
  zonedDay,
} from "@tishu/shared";
import { useCan, useTeamTimeZone } from "@/lib/me";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { EraseMemberForm } from "@/components/DataControls";
import { ListSkeleton } from "@/components/Skeleton";
import { templatesQuery } from "@/components/Templates";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const ROLE_HINTS: Record<Role, string> = {
  owner: "Runs the team, including owners and admins",
  admin: "Runs the team and every project",
  lead: "Plans and assigns work in their projects",
  member: "Works on tasks in their projects",
  guest: "Can look, but not create or assign",
};
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textInput =
  "min-h-11 min-w-0 rounded-lg border border-border bg-card px-3 text-md text-foreground";
const smallButton =
  "min-h-11 cursor-pointer rounded-md border border-border bg-card px-2.5 text-sm font-semibold";
const primaryButton =
  "min-h-12 cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground disabled:opacity-50";
const secondaryButton =
  "min-h-12 cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-foreground";

const ERROR_TEXT: Record<string, string> = {
  email_taken: "Someone in this team already uses that email.",
  last_owner: "The team needs at least one owner.",
  not_yourself: "You can't change your own role or email. Ask another owner.",
  forbidden: "Only an owner can do that for owners and admins.",
  bad_request: "Check the details. The end date can't be in the past.",
};
const errorText = (error: unknown, fallback: string) =>
  (error instanceof ApiError && ERROR_TEXT[error.code]) || fallback;

function statusOf(member: MemberSummary): { label: string; waiting: boolean } {
  switch (member.status) {
    case "revoked":
      return { label: "Access off", waiting: true };
    case "ended":
      return { label: "Ended", waiting: true };
    case "invited":
      return { label: "Invited · not signed in yet", waiting: true };
    case "active": {
      const devices = `${member.deviceCount} ${member.deviceCount === 1 ? "device" : "devices"}`;
      return { label: `Signed in · ${devices}`, waiting: false };
    }
  }
}

function summaryLine(members: MemberSummary[]) {
  const current = members.filter((m) => m.status === "invited" || m.status === "active");
  const waiting = current.filter((m) => m.status === "invited").length;
  const total = `${current.length} ${current.length === 1 ? "member" : "members"}`;
  return waiting === 0 ? `${total} · all signed in` : `${total} · ${waiting} not signed in yet`;
}

const projectsText = (member: MemberSummary) =>
  member.role === "owner" || member.role === "admin"
    ? "Everything"
    : member.projects.map((p) => p.name).join(", ") || "None yet";

function MemberRow({
  member,
  isYou,
  canManage,
  onEdit,
  onReset,
  onRestore,
  onResend,
  onErase,
  timeZone,
}: {
  member: MemberSummary;
  isYou: boolean;
  canManage: boolean;
  onEdit: () => void;
  onReset: () => void;
  onRestore: () => void;
  /** Step 5.02: there only when email is set up. */
  onResend?: () => void;
  /** Step 5.06: owners only, for someone who has left. */
  onErase?: () => void;
  timeZone: string;
}) {
  const status = statusOf(member);
  const sub = [
    member.email,
    member.endsOn ? `Ends ${formatZonedDay(member.endsOn, timeZone)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <tr className="border-t border-muted" data-testid="member-row">
      <td className="px-4 py-3.5">
        <span className="flex items-center gap-2.5">
          <span className="inline-flex size-[34px] flex-none items-center justify-center rounded-full bg-accent text-sm font-bold text-link">
            {member.name.charAt(0).toUpperCase()}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="font-semibold">{isYou ? `${member.name} (you)` : member.name}</span>
            <span className="truncate text-xs text-muted-foreground">{sub}</span>
          </span>
        </span>
      </td>
      <td className="px-2 py-3.5">{ROLE_LABELS[member.role]}</td>
      <td className="max-w-[220px] px-2 py-3.5 text-secondary-foreground">
        {projectsText(member)}
      </td>
      <td className="px-2 py-3.5">
        <span
          className={cn(
            "whitespace-nowrap rounded-xs px-2 py-[3px] text-xs font-semibold",
            status.waiting ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok",
          )}
        >
          {status.label}
        </span>
      </td>
      <td className="px-4 py-3.5 text-right whitespace-nowrap">
        {(isYou || canManage) && (
          <button type="button" onClick={onEdit} className={cn(smallButton, "text-foreground")}>
            Edit
          </button>
        )}
        {!isYou && canManage && (
          <>
            {onResend && member.status === "invited" && !member.linked && member.email && (
              <button
                type="button"
                onClick={onResend}
                className={cn(smallButton, "ml-1.5 text-foreground")}
              >
                Resend invite
              </button>
            )}
            {member.linked && member.status !== "revoked" && (
              <button
                type="button"
                onClick={onReset}
                className={cn(smallButton, "ml-1.5 text-foreground")}
              >
                Reset sign-in
              </button>
            )}
            {onErase &&
              !member.erased &&
              (member.status === "revoked" || member.status === "ended") && (
                <button
                  type="button"
                  onClick={onErase}
                  className={cn(smallButton, "ml-1.5 text-danger")}
                >
                  Remove data
                </button>
              )}
            {member.erased ? null : member.status === "revoked" ? (
              <button
                type="button"
                onClick={onRestore}
                className={cn(smallButton, "ml-1.5 text-foreground")}
              >
                Restore
              </button>
            ) : (
              <>
                {(member.status === "active" || member.status === "invited") && (
                  <Link
                    to="/admin/handover/$id"
                    params={{ id: member.id }}
                    search={{ action: "end" }}
                    className={cn(
                      smallButton,
                      "ml-1.5 inline-flex items-center text-foreground no-underline",
                    )}
                  >
                    End
                  </Link>
                )}
                <Link
                  to="/admin/handover/$id"
                  params={{ id: member.id }}
                  search={{ action: "revoke" }}
                  className={cn(
                    smallButton,
                    "ml-1.5 inline-flex items-center text-danger no-underline",
                  )}
                >
                  Revoke
                </Link>
              </>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

export function ProjectPicker({
  projects,
  picked,
  onChange,
}: {
  projects: { id: string; name: string }[];
  picked: string[];
  onChange: (picked: string[]) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className={fieldLabel}>Can see these projects</span>
      <div className="flex flex-wrap gap-1.5">
        {projects.map((project) => {
          const on = picked.includes(project.id);
          return (
            <button
              key={project.id}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(on ? picked.filter((p) => p !== project.id) : [...picked, project.id])
              }
              className={cn(
                "min-h-11 cursor-pointer rounded-sm border px-3 text-sm font-semibold",
                on
                  ? "border-primary bg-accent text-link"
                  : "border-border bg-card text-secondary-foreground",
              )}
            >
              {project.name}
            </button>
          );
        })}
      </div>
      {projects.length === 0 && (
        <Link
          to="/admin/projects"
          className="flex min-h-11 items-center justify-center rounded-md border border-border bg-card text-base font-semibold text-foreground no-underline hover:text-foreground"
        >
          Create a project first
        </Link>
      )}
    </div>
  );
}

export function RolePicker({
  value,
  allowed,
  disabled,
  onChange,
}: {
  value: Role;
  allowed: readonly Role[];
  disabled?: boolean;
  onChange: (role: Role) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className={fieldLabel}>Role</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const role = ROLES.find((r) => r === e.target.value);
          if (role) onChange(role);
        }}
        className={cn(textInput, "disabled:opacity-60")}
      >
        {allowed.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </select>
      <span className="text-xs text-muted-foreground">{ROLE_HINTS[value]}</span>
    </label>
  );
}

const seesEverything = (role: Role) => role === "owner" || role === "admin";

function AddMemberForm({
  projects,
  allowedRoles,
  onCreated,
}: {
  projects: { id: string; name: string }[];
  allowedRoles: readonly Role[];
  onCreated: (member: MemberSummary, emailed: boolean | undefined) => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [picked, setPicked] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [playbookId, setPlaybookId] = useState("");
  const templates = useQuery(templatesQuery);
  // Step 2.09: playbooks written for this role, whose project you can see.
  const playbooks = (templates.data?.templates ?? []).filter(
    (template) => template.playbook?.role === role && template.playbook.projectId !== null,
  );
  const playbook = playbooks.find((template) => template.id === playbookId);

  const add = useMutation({
    mutationFn: () =>
      api.post(memberResponseSchema, "/api/members", {
        name,
        email,
        role,
        projectIds: seesEverything(role) ? [] : picked,
        endsOn: endsOn || null,
        playbookId: playbook?.id ?? null,
      }),
    onSuccess: (result) => onCreated(result.member, result.emailed),
  });

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <h2 className="text-lg font-bold">Add member</h2>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Full name</span>
        <input
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={textInput}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Email</span>
        <input
          required
          type="email"
          maxLength={254}
          autoComplete="off"
          placeholder="name@gmail.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={textInput}
        />
        <span className="text-xs text-muted-foreground">
          They sign in with this address, by Google, Microsoft or an email code. Nobody else can.
        </span>
      </label>
      <RolePicker value={role} allowed={allowedRoles} onChange={setRole} />
      {!seesEverything(role) && (
        <ProjectPicker projects={projects} picked={picked} onChange={setPicked} />
      )}
      {playbooks.length > 0 && (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Start with playbook (optional)</span>
          <select
            value={playbook?.id ?? ""}
            onChange={(e) => setPlaybookId(e.target.value)}
            className={textInput}
          >
            <option value="">No playbook</option>
            {playbooks.map((template) => (
              <option key={template.id} value={template.id}>
                {template.title}
              </option>
            ))}
          </select>
          {playbook && (
            <span className="text-xs text-muted-foreground">
              {playbook.steps.length} tasks on {playbook.playbook?.projectName}, starting the day
              they first sign in. They&apos;ll be able to see that project.
            </span>
          )}
        </label>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Access ends (optional)</span>
        <input
          type="date"
          value={endsOn}
          onChange={(e) => setEndsOn(e.target.value)}
          className={textInput}
        />
      </label>
      {add.isError && (
        <ErrorNote
          error={add.error}
          fallback=""
          text={errorText(add.error, "Couldn't add them. Check the details and try again.")}
        />
      )}
      <button type="submit" disabled={add.isPending} className={primaryButton}>
        Add member
      </button>
    </form>
  );
}

function EditMemberForm({
  member,
  isYou,
  timeZone,
  projects,
  allowedRoles,
  onDone,
}: {
  member: MemberSummary;
  isYou: boolean;
  timeZone: string;
  projects: { id: string; name: string }[];
  allowedRoles: readonly Role[];
  onDone: () => void;
}) {
  const startEndsOn = member.endsOn === null ? "" : zonedDay(member.endsOn, timeZone);
  const [name, setName] = useState(member.name);
  const [email, setEmail] = useState(member.email ?? "");
  const [role, setRole] = useState<Role>(member.role);
  const [picked, setPicked] = useState(member.projects.map((p) => p.id));
  const [endsOn, setEndsOn] = useState(startEndsOn);
  const roles = allowedRoles.includes(member.role) ? allowedRoles : [member.role];
  const emailChanged = email.trim().toLowerCase() !== (member.email ?? "");

  const save = useMutation({
    mutationFn: () =>
      api.patch(memberResponseSchema, `/api/members/${member.id}`, {
        name,
        ...(emailChanged && { email }),
        ...(role !== member.role && { role }),
        ...(!seesEverything(role) && { projectIds: picked }),
        ...(endsOn !== startEndsOn && { endsOn: endsOn || null }),
      }),
    onSuccess: onDone,
  });

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 className="text-lg font-bold">Edit {member.name}</h2>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Full name</span>
        <input
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={textInput}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Email</span>
        <input
          required
          type="email"
          maxLength={254}
          disabled={isYou}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={cn(textInput, "disabled:opacity-60")}
        />
        {emailChanged && (
          <span className="rounded-md bg-warn-soft px-2.5 py-2 text-sm font-semibold text-warn">
            Saving signs them out everywhere. They sign in again with the new address.
          </span>
        )}
      </label>
      <RolePicker value={role} allowed={roles} disabled={isYou} onChange={setRole} />
      {!seesEverything(role) && (
        <ProjectPicker projects={projects} picked={picked} onChange={setPicked} />
      )}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Access ends</span>
        <input
          type="date"
          value={endsOn}
          onChange={(e) => setEndsOn(e.target.value)}
          className={textInput}
        />
      </label>
      {save.isError && (
        <ErrorNote
          error={save.error}
          fallback=""
          text={errorText(save.error, "Couldn't save. Check the details and try again.")}
        />
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <button type="submit" disabled={save.isPending} className={primaryButton}>
          Save
        </button>
        <button type="button" onClick={onDone} className={secondaryButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function InviteView({
  member,
  emailed,
  teamName,
  onDone,
}: {
  member: MemberSummary;
  emailed: boolean | undefined;
  teamName: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const firstName = member.name.split(/\s+/)[0] ?? member.name;
  const message = inviteMessage(teamName, location.origin, member.email ?? "");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-bold">{firstName} is on the list</h2>
        <div className="text-sm text-muted-foreground">
          {ROLE_LABELS[member.role]} · {projectsText(member)}
        </div>
      </div>
      {emailed !== undefined && (
        <p
          role="status"
          data-testid="invite-emailed"
          className={cn(
            "rounded-lg px-3.5 py-2.5 text-sm font-semibold",
            emailed ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn",
          )}
        >
          {emailed
            ? `We emailed the invite to ${member.email ?? "them"}. You can also send this message yourself.`
            : "The invite email didn't go. Send this message yourself."}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Message to send</span>
        <div
          data-testid="invite-message"
          className="rounded-lg bg-background p-3 text-base leading-[1.55] whitespace-pre-line"
        >
          {message}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(message).then(() => setCopied(true));
          }}
          className={primaryButton}
        >
          {copied ? "Copied" : "Copy message"}
        </button>
        <button type="button" onClick={onDone} className={secondaryButton}>
          Add another
        </button>
      </div>
    </div>
  );
}

const HOW_IT_WORKS = [
  ["1. Add their details", "Name, email, role and which projects they can see."],
  ["2. Send the message", "It says where to go and which Google account to use."],
  ["3. They sign in", "Only the address you added gets in, by a way your team allows."],
] as const;

type Panel =
  | { kind: "add"; key: number }
  | { kind: "invite"; member: MemberSummary; emailed: boolean | undefined }
  | {
      kind: "edit";
      member: MemberSummary;
    }
  | { kind: "erase"; member: MemberSummary };

export function Members() {
  const timeZone = useTeamTimeZone();
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<Panel>({ kind: "add", key: 0 });
  const [actionError, setActionError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: queryKeys.members,
    queryFn: () => api.get(listMembersResponseSchema, "/api/members"),
  });
  const options = useQuery({
    queryKey: queryKeys.memberOptions,
    queryFn: () => api.get(memberOptionsResponseSchema, "/api/members/options"),
  });
  const health = useQuery({
    queryKey: queryKeys.teamHealth,
    queryFn: () => api.get(teamHealthResponseSchema, "/api/team/health"),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.members });
  const newForm = () => setPanel((p) => ({ kind: "add", key: p.kind === "add" ? p.key + 1 : 0 }));

  const erases = useCan("erase_member");
  const yourRole = list.data?.yourRole ?? "admin";
  const allowedRoles = ROLES.filter((role) => canManageRole(yourRole, role));

  const [actionNote, setActionNote] = useState<string | null>(null);
  const action = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: "restore" | "reset-sign-in" }) =>
      api.post(memberResponseSchema, `/api/members/${id}/${kind}`),
    onSuccess: () => {
      setActionError(null);
      setActionNote(null);
      return refresh();
    },
    onError: (error) => setActionError(errorText(error, "That didn't work. Try again.")),
  });
  const resend = useMutation({
    mutationFn: (member: MemberSummary) =>
      api.post(resendInviteResponseSchema, `/api/members/${member.id}/invite`, {}),
    onSuccess: (_result, member) => {
      setActionError(null);
      setActionNote(`Invite emailed to ${member.email ?? member.name}.`);
    },
    onError: (error) => {
      setActionNote(null);
      setActionError(errorText(error, "The invite email didn't go. Try again later."));
    },
  });

  return (
    <div className="flex flex-wrap content-start gap-6 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <section className="flex min-w-0 flex-[999_1_520px] flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="text-title font-bold tracking-[-0.02em]">Members</h1>
            <div className="text-base text-muted-foreground">
              {list.data ? summaryLine(list.data.members) : " "}
            </div>
          </div>
          <button
            type="button"
            onClick={newForm}
            className="min-h-11 cursor-pointer rounded-lg bg-button hover:bg-button-hover px-4 text-base font-semibold text-button-foreground"
          >
            + Add member
          </button>
        </div>
        {health.data?.stale && (
          <div
            role="status"
            className="rounded-lg bg-warn-soft px-3.5 py-2.5 text-sm font-semibold text-warn"
          >
            Reminders may not be going out.{" "}
            {health.data.lastCronAt
              ? `The last run was ${formatZonedDateTime(health.data.lastCronAt, timeZone)}.`
              : "They haven't run yet."}
          </div>
        )}
        {list.data && onlyOneOwner(list.data.members) && (
          <div
            role="status"
            data-testid="one-owner"
            className="rounded-lg bg-warn-soft px-3.5 py-2.5 text-sm font-semibold text-warn"
          >
            This team has only one owner. If that account is lost, nobody can manage owners or
            admins. Make a second person you trust an owner.
          </div>
        )}
        {actionNote && (
          <p role="status" data-testid="action-note" className="text-sm text-ok">
            {actionNote}
          </p>
        )}
        {actionError && (
          <p role="alert" className="text-sm text-danger">
            {actionError}
          </p>
        )}
        {list.isPending && <ListSkeleton />}
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load members. Reload to try again." />
        )}
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full min-w-[720px] border-collapse text-base">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="px-4 py-3.5 font-bold">Name</th>
                <th className="px-2 py-3.5 font-bold">Role</th>
                <th className="px-2 py-3.5 font-bold">Projects</th>
                <th className="px-2 py-3.5 font-bold">Status</th>
                <th className="px-4 py-3.5 text-right font-bold">Access</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.members.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  isYou={member.id === list.data.youId}
                  canManage={canManageRole(list.data.yourRole, member.role)}
                  onEdit={() => setPanel({ kind: "edit", member })}
                  onReset={() => {
                    if (
                      window.confirm(
                        `Reset ${member.name}'s sign-in? They're signed out everywhere and sign in again.`,
                      )
                    ) {
                      action.mutate({ id: member.id, kind: "reset-sign-in" });
                    }
                  }}
                  onRestore={() => action.mutate({ id: member.id, kind: "restore" })}
                  timeZone={timeZone}
                  onResend={list.data.emailOn ? () => resend.mutate(member) : undefined}
                  onErase={erases ? () => setPanel({ kind: "erase", member }) : undefined}
                />
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
          {HOW_IT_WORKS.map(([title, body]) => (
            <div
              key={title}
              className="rounded-md border border-border bg-card p-3.5 text-sm leading-normal text-secondary-foreground"
            >
              <b className="mb-0.5 block text-foreground">{title}</b>
              {body}
            </div>
          ))}
        </div>
      </section>

      <section
        aria-label={
          panel.kind === "edit"
            ? "Edit member"
            : panel.kind === "erase"
              ? "Remove personal data"
              : "Add member"
        }
        className="flex max-w-full flex-[1_1_340px] flex-col gap-4 self-start rounded-xl border border-border bg-card p-[22px]"
      >
        {panel.kind === "erase" && (
          <EraseMemberForm key={panel.member.id} member={panel.member} onDone={newForm} />
        )}
        {panel.kind === "invite" && (
          <InviteView
            member={panel.member}
            emailed={panel.emailed}
            teamName={options.data?.teamName ?? ""}
            onDone={newForm}
          />
        )}
        {panel.kind === "edit" && (
          <EditMemberForm
            key={panel.member.id}
            member={panel.member}
            isYou={panel.member.id === list.data?.youId}
            timeZone={options.data?.timeZone ?? timeZone}
            projects={options.data?.projects ?? []}
            allowedRoles={allowedRoles}
            onDone={() => {
              newForm();
              void refresh();
            }}
          />
        )}
        {panel.kind === "add" && (
          <AddMemberForm
            key={panel.key}
            projects={options.data?.projects ?? []}
            allowedRoles={allowedRoles}
            onCreated={(member, emailed) => {
              setPanel({ kind: "invite", member, emailed });
              void refresh();
            }}
          />
        )}
      </section>
    </div>
  );
}
