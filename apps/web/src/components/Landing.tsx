import {
  ApiError,
  TEAM_SIZE_LABELS,
  TEAM_SIZES,
  type TeamSize,
  WAITLIST_NOTE_MAX,
  waitlistResponseSchema,
} from "@tishu/shared";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

// Step 1.18: the public page signed-out visitors see at `/`. No design file: built from the sign-in screen's tokens.
// Only features that exist are described as live; everything else is labelled "coming". No third-party scripts.

/** Where people ask to be taken off the list. Set at build time; without it the note says to reply to our email. */
const PRIVACY_EMAIL = (import.meta.env.VITE_PRIVACY_EMAIL as string | undefined)?.trim() || null;

const SHOTS = [
  {
    src: "/landing/map.jpg",
    width: 1280,
    height: 800,
    title: "The project map",
    text: "Every branch of your work on one screen, with who leads it, what is late and who is stuck.",
  },
  {
    src: "/landing/guide.jpg",
    width: 390,
    height: 844,
    title: "Tasks that teach",
    text: "Each task carries its checklist and the guide that explains how, so nobody waits for a call.",
  },
  {
    src: "/landing/review.jpg",
    width: 390,
    height: 844,
    title: "Hand in, then review",
    text: "Work comes back with a note and links. The reviewer approves it or asks for changes.",
  },
] as const;

const LIVE = [
  "Sign in with Google. Only people an admin adds can join.",
  "A project tree with a lead for each branch.",
  "Tasks with checklists, deadlines, comments and @mentions.",
  "Guides and a prompt library, linked to projects and tasks.",
  "Hand in and review, with the whole history kept.",
  "Daily check-ins that tell the right people when someone is blocked.",
  "The project map as the founder's home screen.",
  "One inbox for everything that needs you.",
];

const COMING = [
  "Install it as an app, with reminders on your phone",
  "Files, playbooks and handover notes",
  "A skill map and certificates for interns",
  "A weekly review, goals and a decision log",
  "AI that drafts tasks and checks work before review",
  "Sign-up for any team, without an invite",
  "GitHub, calendar and chat integrations",
];

const card = "rounded-lg border border-border bg-card";
const field =
  "min-h-12 w-full rounded-md border border-border bg-card px-3.5 text-md text-foreground placeholder:text-muted-foreground";

function errorText(error: unknown) {
  if (error instanceof ApiError && error.code === "rate_limited") {
    return "Too many signups from here just now. Try again in an hour.";
  }
  if (error instanceof ApiError && error.status === 400) {
    return "Check your email address and pick a team size.";
  }
  return "That didn't go through. Check your connection and try again.";
}

function WaitlistForm() {
  const ids = { email: useId(), size: useId(), note: useId(), trap: useId(), privacy: useId() };
  const [email, setEmail] = useState("");
  const [teamSize, setTeamSize] = useState<TeamSize | "">("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState("");
  const join = useMutation({
    mutationFn: () =>
      api.post(waitlistResponseSchema, "/api/waitlist", {
        email,
        teamSize,
        ...(note.trim() && { note }),
        ...(website && { website }),
      }),
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!teamSize || join.isPending) return;
    join.mutate();
  };

  if (join.isSuccess) {
    return (
      <div role="status" className={cn(card, "flex flex-col gap-1.5 p-5")}>
        <p className="text-lg font-bold">You’re on the list</p>
        <p className="text-md leading-normal text-muted-foreground">
          We’ll email you when TishU opens to more teams. Nothing else.
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Join the waitlist"
      aria-describedby={ids.privacy}
      className={cn(card, "flex flex-col gap-4 p-5")}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.email} className="text-sm font-semibold">
          Work email
        </label>
        <input
          id={ids.email}
          type="email"
          required
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className={field}
        />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-semibold">How many people are on your team?</legend>
        <div className="grid grid-cols-2 gap-2">
          {TEAM_SIZES.map((size) => (
            <label
              key={size}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border border-border bg-card px-3 text-base",
                teamSize === size && "border-foreground font-semibold",
              )}
            >
              <input
                type="radio"
                name="teamSize"
                value={size}
                required
                checked={teamSize === size}
                onChange={() => setTeamSize(size)}
                className="size-4 accent-ok"
              />
              {TEAM_SIZE_LABELS[size]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={ids.note} className="text-sm font-semibold">
          Anything we should know?{" "}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id={ids.note}
          rows={3}
          maxLength={WAITLIST_NOTE_MAX}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={cn(field, "py-2.5")}
        />
      </div>
      {/* The honeypot. People never see it or reach it with Tab; a bot that fills every field gets nothing stored. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor={ids.trap}>Leave this empty</label>
        <input
          id={ids.trap}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
        />
      </div>
      {join.isError && (
        <p role="alert" className="text-base font-semibold text-danger">
          {errorText(join.error)}
        </p>
      )}
      <button
        type="submit"
        disabled={join.isPending}
        className="min-h-[52px] cursor-pointer rounded-lg bg-button text-[16px] font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50"
      >
        {join.isPending ? "Adding you…" : "Join the waitlist"}
      </button>
      <p id={ids.privacy} className="text-sm leading-normal text-muted-foreground">
        We keep your email, your team size and your note, only to tell you when TishU opens. We
        don’t share them and this page has no trackers.{" "}
        {PRIVACY_EMAIL ? (
          <>
            To be taken off the list, email{" "}
            <a href={`mailto:${PRIVACY_EMAIL}`} className="font-semibold text-foreground">
              {PRIVACY_EMAIL}
            </a>
            .
          </>
        ) : (
          "To be taken off the list, reply to any email from us and say so."
        )}
      </p>
    </form>
  );
}

export function Landing() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="bg-black">
        <div className="mx-auto flex max-w-[1080px] items-center justify-between gap-4 px-5 py-3">
          <span className="flex items-center gap-2.5">
            <img src="/logo-mark.png" alt="" width={36} height={36} className="size-9" />
            <span className="text-lg font-bold text-white">TishU</span>
          </span>
          <Link
            to="/signin"
            className="flex min-h-11 items-center rounded-md px-3 text-base font-semibold text-white no-underline hover:text-white"
          >
            Sign in
          </Link>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1080px] flex-col gap-14 px-5 pt-10 pb-16">
        <section className="flex max-w-[680px] flex-col gap-4">
          <h1 className="text-[34px] leading-[1.15] font-bold tracking-[-0.02em] md:text-[44px]">
            Know what your team is doing, in one screen.
          </h1>
          <p className="text-lg leading-normal text-muted-foreground">
            TishU is a workspace for small teams of 2 to 15 people, often with interns. A founder
            opens it and sees what is happening, who is stuck and what to do next. A new person can
            start useful work on day one without a call.
          </p>
          <a
            href="#waitlist"
            className="flex min-h-[52px] items-center justify-center self-start rounded-lg bg-button px-6 text-[16px] font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground"
          >
            Join the waitlist
          </a>
        </section>

        <section aria-labelledby="shots-heading" className="flex flex-col gap-5">
          <h2 id="shots-heading" className="text-title font-bold tracking-[-0.02em]">
            What it looks like
          </h2>
          <p className="-mt-2 text-sm text-muted-foreground">
            Screenshots of the real app, with made-up names.
          </p>
          <div className="grid gap-5 md:grid-cols-[2fr_1fr_1fr]">
            {SHOTS.map((shot) => (
              <figure key={shot.src} className={cn(card, "flex flex-col overflow-hidden")}>
                <img
                  src={shot.src}
                  alt={`${shot.title}: ${shot.text}`}
                  width={shot.width}
                  height={shot.height}
                  loading="lazy"
                  decoding="async"
                  data-testid="landing-shot"
                  className="h-auto w-full border-b border-border bg-muted object-cover object-top md:aspect-[9/14]"
                />
                <figcaption className="flex flex-col gap-1 p-4">
                  <span className="text-md font-bold">{shot.title}</span>
                  <span className="text-base leading-normal text-muted-foreground">
                    {shot.text}
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section className="grid gap-5 md:grid-cols-2">
          <div className={cn(card, "flex flex-col gap-3 p-5")}>
            <h2 className="text-lg font-bold">Live now</h2>
            <ul className="flex flex-col gap-2 text-base leading-normal">
              {LIVE.map((item) => (
                <li key={item} className="flex gap-2.5">
                  <span aria-hidden="true" className="mt-2 size-2 flex-none rounded-full bg-ok" />
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className={cn(card, "flex flex-col gap-3 p-5")}>
            <h2 className="text-lg font-bold">Coming</h2>
            <ul className="flex flex-col gap-2 text-base leading-normal text-muted-foreground">
              {COMING.map((item) => (
                <li key={item} className="flex gap-2.5">
                  <span
                    aria-hidden="true"
                    className="mt-2 size-2 flex-none rounded-full border border-muted-foreground"
                  />
                  <span>
                    {item} <span className="sr-only">(coming)</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          id="waitlist"
          aria-labelledby="waitlist-heading"
          className="flex max-w-[520px] scroll-mt-6 flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <h2 id="waitlist-heading" className="text-title font-bold tracking-[-0.02em]">
              Join the waitlist
            </h2>
            <p className="text-md leading-normal text-muted-foreground">
              TishU is open to a few teams for now. Leave your email and we’ll tell you when there’s
              room for yours.
            </p>
          </div>
          <WaitlistForm />
        </section>
      </main>
      <footer className="mx-auto flex max-w-[1080px] flex-wrap gap-x-4 px-5 pb-10">
        <Link to="/privacy" className="flex min-h-11 items-center text-sm text-link">
          Privacy
        </Link>
        <Link to="/terms" className="flex min-h-11 items-center text-sm text-link">
          Terms
        </Link>
        <Link to="/what-we-store" className="flex min-h-11 items-center text-sm text-link">
          What we store
        </Link>
      </footer>
    </div>
  );
}
