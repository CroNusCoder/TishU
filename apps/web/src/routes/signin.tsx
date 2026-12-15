import { startPageFor } from "@tishu/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { CreateTeamForm } from "@/components/CreateTeam";
import { InstallCard } from "@/components/InstallCard";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { actorOf, meQuery } from "@/lib/me";
import {
  cleanCode,
  parseAllowed,
  providerList,
  signInOptionsQuery,
  startEmailCode,
  startUrl,
  verifyEmailCode,
} from "@/lib/sign-in";
import { SETUP_BLOCK_MESSAGES, setupStateQuery } from "@/lib/teams";

type SignInSearch = { error?: string; account?: string; returnTo?: string; allowed?: string };

const text = (value: unknown) =>
  typeof value === "string" && value.length <= 512 ? value : undefined;

/** Plain words for each way a sign-in can come back. Anything unknown gets the general message. */
const MESSAGES: Record<string, string> = {
  failed: "That sign-in didn't work. Try again.",
  cancelled: "Sign-in was cancelled. Try again when you're ready.",
  too_many: "Too many sign-in tries. Wait a few minutes and try again.",
  unavailable: "Sign-in isn't set up here yet. Ask the person who runs TishU for your team.",
};

/** Google's "G" and Microsoft's squares, kept as files because their brand colours aren't TishU tokens. */
function GoogleMark() {
  return <img src="/icons/google-g.svg" alt="" width={20} height={20} />;
}

function MicrosoftMark() {
  return <img src="/icons/microsoft.svg" alt="" width={20} height={20} />;
}

const googleButton =
  "flex min-h-[54px] items-center justify-center gap-3 rounded-lg border border-border bg-card px-4 text-[16px] font-semibold text-foreground no-underline hover:bg-accent hover:text-foreground";

/**
 * The Google account they used isn't on any team, or only on ones they've left. Step 5.01: the server gave this
 * browser a short setup pass, so they can start a team of their own here when sign-ups are open to them.
 */
function NotInvited({ account }: { account?: string }) {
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
            "That account isn’t on a TishU team."
          )}{" "}
          To join one, ask its admin to add the email address you signed in with.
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
      <a href="/signin" className={googleButton}>
        Use a different account
      </a>
    </div>
  );
}

/**
 * Step 5.03: a six-digit code by email, for people without a Google or Microsoft account. Two steps on one card: the
 * address, then the code. The server answers the same whether or not the address is on a team.
 */
function EmailCodeForm({ returnTo }: { returnTo?: string }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (address: string) => startEmailCode(address, returnTo),
    onSuccess: (_, address) => {
      setSentTo(address);
      setCode("");
    },
  });
  const verify = useMutation({
    mutationFn: () => verifyEmailCode(sentTo ?? "", code, returnTo),
    // A full page load, so the new session cookie and everything behind it starts fresh.
    onSuccess: ({ next }) => window.location.assign(next),
  });
  const input =
    "min-h-[48px] w-full rounded-lg border border-border bg-background px-3 text-[16px] text-foreground";
  const primary =
    "flex min-h-[48px] cursor-pointer items-center justify-center rounded-lg bg-button text-[16px] font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";

  if (!sentTo) {
    return (
      <form
        data-testid="email-code-start"
        className="flex flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          start.mutate(email.trim());
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm font-semibold text-muted-foreground">
          Or get a code by email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
            className={input}
          />
        </label>
        <button type="submit" disabled={start.isPending} className={primary}>
          {start.isPending ? "Sending…" : "Email me a code"}
        </button>
        {start.isError && (
          <ErrorNote error={start.error} fallback="Couldn't send a code. Try again." />
        )}
      </form>
    );
  }

  return (
    <form
      data-testid="email-code-verify"
      className="flex flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        verify.mutate();
      }}
    >
      <p className="text-md leading-normal">
        If <span className="font-semibold break-all">{sentTo}</span> can sign in here, a code is on
        its way. It works for 10 minutes.
      </p>
      <label className="flex flex-col gap-1.5 text-sm font-semibold text-muted-foreground">
        Six-digit code
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          pattern="[0-9]{6}"
          value={code}
          onChange={(event) => setCode(cleanCode(event.target.value))}
          className={`${input} tracking-[0.3em]`}
        />
      </label>
      <button
        type="submit"
        disabled={verify.isPending || verify.isSuccess || code.length !== 6}
        className={primary}
      >
        Sign in
      </button>
      {verify.isError && <ErrorNote error={verify.error} fallback="That didn't work. Try again." />}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={start.isPending}
          onClick={() => start.mutate(sentTo)}
          className="min-h-11 cursor-pointer rounded-lg border border-border bg-card px-3 text-sm font-semibold disabled:opacity-60"
        >
          Send a new code
        </button>
        <button
          type="button"
          onClick={() => {
            setSentTo(null);
            verify.reset();
            start.reset();
          }}
          className="min-h-11 cursor-pointer rounded-lg border border-border bg-card px-3 text-sm font-semibold"
        >
          Use another address
        </button>
      </div>
      {start.isError && (
        <ErrorNote error={start.error} fallback="Couldn't send a code. Try again." />
      )}
    </form>
  );
}

function SignInScreen() {
  const { error, account, returnTo, allowed } = Route.useSearch();
  const options = useQuery(signInOptionsQuery);
  // Before the answer comes, show Google: every TishU has it, and the page doesn't jump.
  const ways = options.data ?? { google: true, microsoft: false, email: false };
  const allowedWays = parseAllowed(allowed);

  return (
    <AuthLayout>
      <div className="flex flex-col gap-[22px]">
        <InstallCard beforeJoining />
        {error === "not_invited" ? (
          <NotInvited account={account} />
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <h1 className="text-[30px] font-bold tracking-[-0.02em]">Join your team</h1>
              <div className="text-md leading-normal text-muted-foreground">
                Sign in with the email address your admin added. This device stays signed in.
              </div>
            </div>
            {error === "method_not_allowed" ? (
              <p role="alert" className="text-base font-semibold text-danger">
                Your team doesn’t use that way to sign in.
                {allowedWays.length > 0 && ` Use ${providerList(allowedWays)} instead.`}
              </p>
            ) : (
              error && (
                <p role="alert" className="text-base font-semibold text-danger">
                  {MESSAGES[error] ?? MESSAGES.failed}
                </p>
              )
            )}
            {ways.google && (
              <a href={startUrl("google", returnTo)} className={googleButton}>
                <GoogleMark />
                Continue with Google
              </a>
            )}
            {ways.microsoft && (
              <a href={startUrl("microsoft", returnTo)} className={googleButton}>
                <MicrosoftMark />
                Continue with Microsoft
              </a>
            )}
            {ways.email && <EmailCodeForm returnTo={returnTo} />}
            <div className="text-center text-sm leading-normal text-muted-foreground">
              Not added yet? Ask your admin to add the email address you use.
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
    allowed: text(search.allowed),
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
