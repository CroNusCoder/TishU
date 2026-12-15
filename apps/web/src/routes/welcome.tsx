import { formatZonedDay, isManager, ROLE_LABELS } from "@tishu/shared";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { AuthLayout } from "@/components/AuthLayout";
import { PushCard } from "@/components/PushCard";
import { meQuery, useMe, useTeamTimeZone } from "@/lib/me";

const bigButton =
  "flex min-h-[54px] cursor-pointer items-center justify-center rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground no-underline hover:text-button-foreground";

/** After a first sign-in that joined a team (step 1.06): what they can see, notifications, then their tasks. */
function Welcome() {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  if (!me) return null;
  const { member, team, projects } = me;
  const firstName = member.name.split(/\s+/)[0] ?? member.name;
  const until = member.endsOn ? ` until ${formatZonedDay(member.endsOn, timeZone)}` : "";

  return (
    <AuthLayout>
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
            {isManager(member.role) ? (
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
          This device stays signed in. Sign out from Team.
        </div>
        <Link to="/" className={bigButton}>
          See my tasks
        </Link>
      </div>
    </AuthLayout>
  );
}

export const Route = createFileRoute("/welcome")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) throw redirect({ to: "/signin", replace: true });
  },
  component: Welcome,
});
