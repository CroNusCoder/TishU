import { startPageFor } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { CreateTeamForm } from "@/components/CreateTeam";
import { InstallCard } from "@/components/InstallCard";
import { ListSkeleton } from "@/components/Skeleton";
import { actorOf, meQuery } from "@/lib/me";
import { SETUP_BLOCK_MESSAGES, setupStateQuery } from "@/lib/teams";

type SignInSearch = { error?: string; account?: string; returnTo?: string };

const text = (value: unknown) =>
  typeof value === "string" && value.length <= 512 ? value : undefined;

/** Plain words for each way a sign-in can come back. Anything unknown gets the general message. */
const MESSAGES: Record<string, string> = {
  failed: "Google sign-in didn't work. Try again.",
  cancelled: "Sign-in was cancelled. Try again when you're ready.",
  too_many: "Too many sign-in tries. Wait a few minutes and try again.",
  unavailable: "Sign-in isn't set up here yet. Ask the person who runs TishU for your team.",
};

/** The Worker runs the whole Google flow (step 1.06). It checks returnTo again, so this only passes it along. */
function googleStartUrl(returnTo?: string) {
  return returnTo?.startsWith("/") && !returnTo.startsWith("//")
    ? `/api/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`
    : "/api/auth/google/start";
}

/** Google's own "G", kept as a file because its brand colours aren't TishU tokens. */
function GoogleMark() {
  return <img src="/icons/google-g.svg" alt="" width={20} height={20} />;
}

const googleButton =
  "flex min-h-[54px] items-center justify-center gap-3 rounded-lg border border-border bg-card px-4 text-[16px] font-semibold text-foreground no-underline hover:bg-accent hover:text-foreground";

/**
 * The Google account they used isn't on any team, or only on ones they've left. Step 5.01: the server gave this
 * browser a short setup pass, so they can start a team of their own here when sign-ups are open to them.
 */
function NotInvited({ account, returnTo }: { account?: string; returnTo?: string }) {
  const setup = useQuery(setupStateQuery);
  const [starting, setStarting] = useState(false);
  const state = setup.data;
  const shown = state?.email ?? account;

  if (state?.canCreate && starting) {
    return (
      <div className="flex flex-col gap-[22px]">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[30px] font-bold tracking-[-0.02em]">Start a team</h1>
          <p className="text-md leading-normal text-muted-foreground">
            Signed in as <span className="font-semibold break-all text-foreground">{shown}</span>.
          </p>
        </div>
        <CreateTeamForm via="setup" onCancel={() => setStarting(false)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[22px]">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[30px] font-bold tracking-[-0.02em]">Not on a team yet</h1>
        <p className="text-md leading-normal text-muted-foreground">
          {shown ? (
            <>
              <span className="font-semibold break-all text-foreground">{shown}</span> isn’t on a
              TishU team.
            </>
          ) : (
            "That Google account isn’t on a TishU team."
          )}{" "}
          To join one, ask its admin to add the address you use with Google.
        </p>
      </div>
      {setup.isPending && <ListSkeleton />}
      {state?.canCreate && (
        <button
          type="button"
          onClick={() => setStarting(true)}
          className="flex min-h-[54px] cursor-pointer items-center justify-center rounded-lg bg-button text-[16px] font-semibold text-button-foreground hover:bg-button-hover"
        >
          Start your own team
        </button>
      )}
      {state?.blocked && (
        <p data-testid="setup-blocked" className="text-md leading-normal">
          {SETUP_BLOCK_MESSAGES[state.blocked]}
          {state.blocked === "not_on_waitlist" && (
            <>
              {" "}
              <a href="/#waitlist" className="font-semibold">
                Join the waitlist
              </a>
            </>
          )}
        </p>
      )}
      <a href={googleStartUrl(returnTo)} className={googleButton}>
        <GoogleMark />
        Use a different account
      </a>
    </div>
  );
}

function SignInScreen() {
  const { error, account, returnTo } = Route.useSearch();

  return (
    <AuthLayout>
      <div className="flex flex-col gap-[22px]">
        <InstallCard beforeJoining />
        {error === "not_invited" ? (
          <NotInvited account={account} returnTo={returnTo} />
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <h1 className="text-[30px] font-bold tracking-[-0.02em]">Join your team</h1>
              <div className="text-md leading-normal text-muted-foreground">
                Sign in with the Google account your admin added. This device stays signed in.
              </div>
            </div>
            {error && (
              <p role="alert" className="text-base font-semibold text-danger">
                {MESSAGES[error] ?? MESSAGES.failed}
              </p>
            )}
            <a href={googleStartUrl(returnTo)} className={googleButton}>
              <GoogleMark />
              Continue with Google
            </a>
            <div className="text-center text-sm leading-normal text-muted-foreground">
              Not added yet? Ask your admin to add the email you use with Google.
            </div>
          </>
        )}
      </div>
    </AuthLayout>
  );
}

export const Route = createFileRoute("/signin")({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    error: text(search.error),
    account: text(search.account),
    returnTo: text(search.returnTo),
  }),
  // Already signed in, from another tab or the back button: straight into the app.
  beforeLoad: async ({ context, search }) => {
    if (search.error) return;
    const me = await context.queryClient.ensureQueryData(meQuery);
    const actor = actorOf(me);
    if (actor) throw redirect({ to: startPageFor(actor), replace: true });
  },
  component: SignInScreen,
});
