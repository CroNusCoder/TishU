import {
  ApiError,
  formatIstDay,
  joinResponseSchema,
  type JoinResponse,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { InstallCard } from "@/components/InstallCard";
import { PushCard } from "@/components/PushCard";
import { api } from "@/lib/api";

const ROLE_LABELS = { admin: "Admin", member: "Member", intern: "Intern" } as const;
const codeInput =
  "min-h-[58px] w-full rounded-md bg-card px-4 font-mono text-[22px] font-bold tracking-[0.06em] text-foreground uppercase";
const bigButton =
  "flex min-h-[54px] cursor-pointer items-center justify-center rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground no-underline hover:text-button-foreground disabled:opacity-50";

function joinErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 429) {
    return "Too many tries. Wait a few minutes and try again.";
  }
  if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
    return "Those codes didn't work. Check both, or ask your admin for a new one.";
  }
  return "Couldn't reach TishU. Check your connection and try again.";
}

function JoinForm({ onJoined }: { onJoined: (result: JoinResponse) => void }) {
  const [teamCode, setTeamCode] = useState("");
  const [memberCode, setMemberCode] = useState("");
  const join = useMutation({
    mutationFn: () => api.post(joinResponseSchema, "/api/join", { teamCode, memberCode }),
    onSuccess: onJoined,
  });

  return (
    <form
      className="flex flex-col gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        join.mutate();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[30px] font-bold tracking-[-0.02em]">Join your team</h1>
        <div className="text-md leading-normal text-muted-foreground">
          Enter the two codes your admin sent you. You only do this once on this phone.
        </div>
      </div>
      <label className="flex flex-col gap-2">
        <span className="text-base font-semibold">Team code</span>
        <input
          required
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={teamCode}
          onChange={(e) => setTeamCode(e.target.value)}
          className={`${codeInput} border border-border`}
        />
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-base font-semibold">Your member code</span>
        <input
          required
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={32}
          value={memberCode}
          onChange={(e) => setMemberCode(e.target.value)}
          className={`${codeInput} border-2 border-primary`}
        />
        <span className="text-sm text-muted-foreground">Works once · it’s yours only</span>
      </label>
      {join.isError && (
        <p role="alert" className="text-base font-semibold text-danger">
          {joinErrorMessage(join.error)}
        </p>
      )}
      <button type="submit" disabled={join.isPending} className={bigButton}>
        Join team
      </button>
      <div className="text-center text-sm leading-normal text-muted-foreground">
        Code expired or not working? Ask your admin for a new one.
      </div>
    </form>
  );
}

function Welcome({ result }: { result: JoinResponse }) {
  const { member, team, projects } = result;
  const firstName = member.name.split(/\s+/)[0] ?? member.name;
  const until = member.endsOn ? ` until ${formatIstDay(member.endsOn)}` : "";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex size-16 items-center justify-center rounded-full bg-ok-soft text-ok">
        <svg
          width="30"
          height="30"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
      </div>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[30px] font-bold tracking-[-0.02em]">You’re in, {firstName}</h1>
        <div className="text-md leading-normal text-muted-foreground">
          {team.name} team · {ROLE_LABELS[member.role]}
          {until}
        </div>
      </div>
      <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5">
        <div className="text-sm font-semibold text-muted-foreground">You can see</div>
        <div className="flex flex-wrap gap-1.5">
          {member.role === "admin" ? (
            <span className="rounded-lg bg-accent px-2.5 py-[5px] text-sm font-semibold text-link">
              Everything
            </span>
          ) : (
            projects.map((project) => (
              <span
                key={project.id}
                className="rounded-lg bg-accent px-2.5 py-[5px] text-sm font-semibold text-link"
              >
                {project.name}
              </span>
            ))
          )}
          <span className="rounded-lg bg-background px-2.5 py-[5px] text-sm font-semibold text-secondary-foreground">
            Team prompts
          </span>
        </div>
      </div>
      <PushCard />
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        This phone stays signed in. Your code no longer works.
      </div>
      <Link to="/" className={bigButton}>
        See my tasks
      </Link>
    </div>
  );
}

function JoinScreen() {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<JoinResponse | null>(null);

  return (
    <AuthLayout>
      {result ? (
        <Welcome result={result} />
      ) : (
        <div className="flex flex-col gap-[22px]">
          <InstallCard beforeJoining />
          <JoinForm
            onJoined={(joined) => {
              // A join's answer has less than /api/me's, so fetch the full record next time it's needed.
              queryClient.removeQueries({ queryKey: queryKeys.me });
              setResult(joined);
            }}
          />
        </div>
      )}
    </AuthLayout>
  );
}

export const Route = createFileRoute("/join")({ component: JoinScreen });
