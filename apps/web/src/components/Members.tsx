import {
  ApiError,
  CODE_EXPIRY_HOURS,
  DEFAULT_CODE_EXPIRY_HOURS,
  formatIstDateTime,
  formatIstDay,
  formatIstDateTime as formatRunTime,
  listMembersResponseSchema,
  teamHealthResponseSchema,
  memberCodeResponseSchema,
  type MemberCodeResponse,
  memberOptionsResponseSchema,
  type MemberSummary,
  okResponseSchema,
  queryKeys,
  type Role,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const ROLE_LABELS: Record<Role, string> = { intern: "Intern", member: "Member", admin: "Admin" };
const ROLE_ORDER: Role[] = ["intern", "member", "admin"];
const HOUR = 60 * 60 * 1000;
const EXPIRY_LABELS: Record<(typeof CODE_EXPIRY_HOURS)[number], string> = {
  24: "24 hours",
  48: "48 hours",
  168: "7 days",
};
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textInput =
  "min-h-11 min-w-0 rounded-lg border border-border bg-card px-3 text-md text-foreground";
const smallButton =
  "min-h-11 cursor-pointer rounded-md border border-border bg-card px-2.5 text-sm font-semibold";

function statusOf(member: MemberSummary, now: number): { label: string; waiting: boolean } {
  if (member.status === "revoked") return { label: "Revoked", waiting: true };
  if (member.status === "active") {
    const devices = `${member.deviceCount} ${member.deviceCount === 1 ? "device" : "devices"}`;
    return { label: `Joined · ${devices}`, waiting: false };
  }
  if (member.codeExpiresAt === null || member.codeExpiresAt <= now) {
    return { label: "Code expired", waiting: true };
  }
  const hours = Math.ceil((member.codeExpiresAt - now) / HOUR);
  return { label: `Code not used · ${hours} h left`, waiting: true };
}

function summaryLine(members: MemberSummary[]) {
  const waiting = members.filter((m) => m.status === "invited").length;
  const total = `${members.length} ${members.length === 1 ? "member" : "members"}`;
  return waiting === 0 ? `${total} · all joined` : `${total} · ${waiting} waiting to join`;
}

function MemberRow({
  member,
  isYou,
  now,
  onRegenerate,
  onRevoke,
}: {
  member: MemberSummary;
  isYou: boolean;
  now: number;
  onRegenerate: () => void;
  onRevoke: () => void;
}) {
  const status = statusOf(member, now);
  const sub = isYou
    ? member.name
    : member.endsOn
      ? `Ends ${formatIstDay(member.endsOn)}`
      : ROLE_LABELS[member.role];
  const projects =
    member.role === "admin"
      ? "Everything"
      : member.projects.map((p) => p.name).join(", ") || "None yet";

  return (
    <tr className="border-t border-muted">
      <td className="px-4 py-3.5">
        <span className="flex items-center gap-2.5">
          <span className="inline-flex size-[34px] flex-none items-center justify-center rounded-full bg-accent text-sm font-bold text-link">
            {member.name.charAt(0).toUpperCase()}
          </span>
          <span className="flex flex-col">
            <span className="font-semibold">{isYou ? "You" : member.name}</span>
            <span className="text-xs text-muted-foreground">{sub}</span>
          </span>
        </span>
      </td>
      <td className="px-2 py-3.5">{ROLE_LABELS[member.role]}</td>
      <td className="max-w-[220px] px-2 py-3.5 text-secondary-foreground">{projects}</td>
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
        {!isYou && (
          <>
            <button
              type="button"
              onClick={onRegenerate}
              className={cn(smallButton, "text-foreground")}
            >
              {member.status === "active" ? "Regenerate" : "New code"}
            </button>
            {member.status !== "revoked" && (
              <button
                type="button"
                onClick={onRevoke}
                className={cn(smallButton, "ml-1.5 text-danger")}
              >
                Revoke
              </button>
            )}
          </>
        )}
      </td>
    </tr>
  );
}

function AddMemberForm({
  projects,
  onCreated,
}: {
  projects: { id: string; name: string }[];
  onCreated: (result: MemberCodeResponse, hours: number) => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("intern");
  const [picked, setPicked] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [hours, setHours] = useState<(typeof CODE_EXPIRY_HOURS)[number]>(DEFAULT_CODE_EXPIRY_HOURS);

  const add = useMutation({
    mutationFn: () =>
      api.post(memberCodeResponseSchema, "/api/members", {
        name,
        role,
        projectIds: role === "admin" ? [] : picked,
        email: email.trim() || null,
        endsOn: endsOn || null,
        codeExpiresInHours: hours,
      }),
    onSuccess: (result) => onCreated(result, hours),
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
      <div className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Role</span>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-background p-1">
          {ROLE_ORDER.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={role === option}
              onClick={() => setRole(option)}
              className={cn(
                "min-h-11 cursor-pointer rounded-md text-base font-semibold",
                role === option ? "bg-card text-foreground" : "text-muted-foreground",
              )}
            >
              {ROLE_LABELS[option]}
            </button>
          ))}
        </div>
      </div>
      {role !== "admin" && (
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
                    setPicked(on ? picked.filter((p) => p !== project.id) : [...picked, project.id])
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
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Email (optional)</span>
          <input
            type="email"
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={textInput}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Internship ends</span>
          <input
            type="date"
            value={endsOn}
            onChange={(e) => setEndsOn(e.target.value)}
            className={textInput}
          />
        </label>
      </div>
      <label className="flex items-center justify-between gap-3 text-base text-secondary-foreground">
        Member code expires if unused in
        <select
          value={hours}
          onChange={(e) => {
            const option = CODE_EXPIRY_HOURS.find((h) => String(h) === e.target.value);
            if (option) setHours(option);
          }}
          className="min-h-11 rounded-md border border-border bg-card px-2 text-base text-foreground"
        >
          {CODE_EXPIRY_HOURS.map((option) => (
            <option key={option} value={option}>
              {EXPIRY_LABELS[option]}
            </option>
          ))}
        </select>
      </label>
      {add.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t add them. Check the details and try again.
        </p>
      )}
      <button
        type="submit"
        disabled={add.isPending}
        className="min-h-12 cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground disabled:opacity-50"
      >
        Generate codes
      </button>
    </form>
  );
}

function CodesView({
  result,
  hours,
  teamName,
  onDone,
}: {
  result: MemberCodeResponse;
  hours: number;
  teamName: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const firstName = result.member.name.split(/\s+/)[0] ?? result.member.name;
  const projects =
    result.member.role === "admin"
      ? "Everything"
      : result.member.projects.map((p) => p.name).join(", ") || "No projects yet";
  const duration = hours === 168 ? "7 days" : `${hours} hours`;
  const message = [
    `Hi ${firstName}, welcome to the ${teamName} team!`,
    `Open ${location.host}/join and enter:`,
    `Team code: ${result.teamCode}`,
    `Your code: ${result.code}`,
    `It works once and expires in ${duration}.`,
  ].join("\n");

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-bold">Codes for {firstName}</h2>
        <div className="text-sm text-muted-foreground">
          {ROLE_LABELS[result.member.role]} · {projects}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="flex flex-col gap-1 rounded-md border border-border p-3">
          <span className="text-xs font-semibold text-muted-foreground">Team code</span>
          <span
            data-testid="team-code"
            className="font-mono text-[17px] font-bold tracking-[0.04em] break-all"
          >
            {result.teamCode}
          </span>
        </div>
        <div className="flex flex-col gap-1 rounded-md border-2 border-primary bg-accent p-[11px]">
          <span className="text-xs font-semibold text-link">Member code · one-time</span>
          <span
            data-testid="member-code"
            className="font-mono text-[17px] font-bold tracking-[0.04em]"
          >
            {result.code}
          </span>
        </div>
      </div>
      <div className="rounded-md bg-warn-soft px-2.5 py-2 text-sm font-semibold text-warn">
        Expires {formatIstDateTime(result.expiresAt)} if not used
      </div>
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
          className="min-h-[46px] cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground"
        >
          {copied ? "Copied" : "Copy message"}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="min-h-[46px] cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-foreground"
        >
          Add another
        </button>
      </div>
    </div>
  );
}

const HOW_IT_WORKS = [
  ["1. Add their details", "Name, role and which projects they can see."],
  ["2. Send both codes", "Team code + their own one-time member code."],
  ["3. They join once", "Their phone stays signed in. The code stops working."],
] as const;

export function Members() {
  const queryClient = useQueryClient();
  const [formKey, setFormKey] = useState(0);
  const [codes, setCodes] = useState<{ result: MemberCodeResponse; hours: number } | null>(null);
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

  const regenerate = useMutation({
    mutationFn: (id: string) =>
      api.post(memberCodeResponseSchema, `/api/members/${id}/code`, {
        codeExpiresInHours: DEFAULT_CODE_EXPIRY_HOURS,
      }),
    onSuccess: (result) => {
      setActionError(null);
      setCodes({ result, hours: DEFAULT_CODE_EXPIRY_HOURS });
      return refresh();
    },
    onError: () => setActionError("Couldn't make a new code. Try again."),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(okResponseSchema, `/api/members/${id}/revoke`),
    onSuccess: () => {
      setActionError(null);
      return refresh();
    },
    onError: (error) =>
      setActionError(
        error instanceof ApiError && error.code === "last_admin"
          ? "A team needs at least one admin."
          : "Couldn't revoke them. Try again.",
      ),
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
            onClick={() => {
              setCodes(null);
              setFormKey((k) => k + 1);
            }}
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
              ? `The last run was ${formatRunTime(health.data.lastCronAt)}.`
              : "They haven't run yet."}
          </div>
        )}
        {actionError && (
          <p role="alert" className="text-sm text-danger">
            {actionError}
          </p>
        )}
        {list.isPending && <ListSkeleton />}
        {list.isError && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t load members. Reload to try again.
          </p>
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
                  now={list.dataUpdatedAt}
                  onRegenerate={() => regenerate.mutate(member.id)}
                  onRevoke={() => {
                    if (window.confirm(`Revoke ${member.name}? All their devices sign out.`)) {
                      revoke.mutate(member.id);
                    }
                  }}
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
        aria-label="Add member"
        className="flex max-w-full flex-[1_1_340px] flex-col gap-4 self-start rounded-xl border border-border bg-card p-[22px]"
      >
        {codes ? (
          <CodesView
            result={codes.result}
            hours={codes.hours}
            teamName={options.data?.teamName ?? ""}
            onDone={() => {
              setCodes(null);
              setFormKey((k) => k + 1);
            }}
          />
        ) : (
          <AddMemberForm
            key={formKey}
            projects={options.data?.projects ?? []}
            onCreated={(result, hours) => {
              setCodes({ result, hours });
              void refresh();
            }}
          />
        )}
      </section>
    </div>
  );
}
