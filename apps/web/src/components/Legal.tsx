import { whatWeStoreSchema } from "@tishu/shared";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import generated from "@/generated/what-we-store.json";

// Step 5.06: the public legal pages. No design file: they follow the landing page's header and the tokens. The privacy
// policy and the terms are DRAFT outlines for a lawyer to finish; the founder must have them reviewed before launch.

const PRIVACY_EMAIL = (import.meta.env.VITE_PRIVACY_EMAIL as string | undefined)?.trim() || null;

const LINKS = [
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
  { to: "/what-we-store", label: "What we store" },
] as const;

function LegalLayout({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="bg-black">
        <div className="mx-auto flex max-w-[860px] items-center justify-between gap-4 px-5 py-3">
          <Link to="/" className="flex min-h-11 items-center gap-2.5 no-underline">
            <img src="/logo-mark.png" alt="" width={36} height={36} className="size-9" />
            <span className="text-lg font-bold text-white">TishU</span>
          </Link>
        </div>
      </header>
      <main className="mx-auto flex max-w-[860px] flex-col gap-6 px-5 pt-8 pb-10">
        <div className="flex flex-col gap-2">
          <h1 className="text-title font-bold tracking-[-0.02em]">{title}</h1>
          <p className="text-md leading-normal text-secondary-foreground">{intro}</p>
        </div>
        {children}
      </main>
      <footer className="mx-auto flex max-w-[860px] flex-wrap gap-x-4 px-5 pb-10">
        {LINKS.map((link) => (
          <Link key={link.to} to={link.to} className="flex min-h-11 items-center text-sm text-link">
            {link.label}
          </Link>
        ))}
      </footer>
    </div>
  );
}

function Draft() {
  return (
    <p
      role="note"
      className="rounded-lg bg-warn-soft px-3.5 py-2.5 text-sm font-semibold text-warn"
      data-testid="draft-note"
    >
      Draft. This is an outline that has not been reviewed by a lawyer yet. It will change before
      TishU opens to everyone.
    </p>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-bold">{title}</h2>
      <div className="flex flex-col gap-2 text-base leading-normal text-secondary-foreground">
        {children}
      </div>
    </section>
  );
}

function Contact() {
  return PRIVACY_EMAIL ? (
    <>
      email{" "}
      <a href={`mailto:${PRIVACY_EMAIL}`} className="font-semibold text-link">
        {PRIVACY_EMAIL}
      </a>
    </>
  ) : (
    <>reply to any email from us</>
  );
}

/** The cookie statement, shared by the privacy page and What we store. */
export function CookieStatement() {
  return (
    <Section title="Cookies">
      <p>
        TishU sets only the cookies it needs to sign you in: <code>tishu_session</code> keeps you
        signed in on this device, and <code>tishu_google</code>, <code>tishu_microsoft</code> and{" "}
        <code>tishu_setup</code> last a few minutes while you sign in or set up a team. Your light
        or dark choice is kept in this browser&apos;s storage.
      </p>
      <p>
        There are no advertising, analytics or tracking cookies, and nothing from another company
        loads on these pages. That is why there is no cookie banner.
      </p>
    </Section>
  );
}

export function PrivacyPage() {
  return (
    <LegalLayout
      title="Privacy"
      intro="What TishU keeps about you and your team, who else handles it, and how to take it with you or delete it."
    >
      <Draft />
      <Section title="What we keep">
        <p>
          Your name and email, the sign-in you use (Google, Microsoft or a code by email), and what
          your team puts into TishU: projects, tasks, comments, guides, check-ins, files and the
          rest. Every table is listed, in plain words, on{" "}
          <Link to="/what-we-store" className="font-semibold text-link">
            What we store
          </Link>
          .
        </p>
        <p>
          Our logs record what kind of request was made and whether it worked. They never hold the
          text of tasks, guides, comments or AI prompts, nor full email addresses.
        </p>
      </Section>
      <Section title="Who sees it">
        <p>
          Your team sees what its roles allow. Guests see only what they are given. Nobody outside
          your team sees your team&apos;s data, except what someone publishes on purpose, such as a
          portfolio or a certificate link.
        </p>
      </Section>
      <Section title="Who handles it for us">
        <p>
          TishU runs on Cloudflare, which stores the data and files. When your team turns AI on, the
          text needed for each request goes to Anthropic, which answers it. Emails go out through an
          email provider, and payments are handled by a payment provider, which keeps your card
          details; we never see them. The final list of providers will be named here before launch.
        </p>
      </Section>
      <Section title="Taking it with you">
        <p>
          Anyone can download what they wrote and what is recorded about them from the Team page. An
          owner can export the whole team as a zip of JSON and files.
        </p>
      </Section>
      <Section title="Deleting it">
        <p>
          An owner can delete the team. It closes at once and can be brought back for 30 days; after
          that every row and file is removed, and we keep only a record that a team was deleted,
          with no names or content.
        </p>
        <p>
          When someone leaves, an owner can remove their personal details. The team keeps the work,
          under the name Former member.
        </p>
      </Section>
      <CookieStatement />
      <Section title="Questions">
        <p>
          To ask what we hold about you, or to have it corrected or deleted, <Contact />.
        </p>
      </Section>
    </LegalLayout>
  );
}

export function TermsPage() {
  return (
    <LegalLayout
      title="Terms"
      intro="An outline of the agreement between TishU and the teams that use it."
    >
      <Draft />
      <Section title="To be written">
        <ul className="list-disc pl-5">
          <li>Who may use TishU, and who agrees on behalf of a team.</li>
          <li>Your content stays yours; what we may do with it to run the service.</li>
          <li>Acceptable use: no illegal content, no attacks on the service, no reselling.</li>
          <li>Plans, payment, renewals, refunds and what happens when a payment fails.</li>
          <li>AI features: answers can be wrong; people stay responsible for their decisions.</li>
          <li>Availability, backups and changes to the service.</li>
          <li>Ending the agreement: exports, the 30 days to undo, then deletion.</li>
          <li>Limits of liability, the governing law and how disputes are handled.</li>
          <li>How we tell you about changes to these terms.</li>
        </ul>
      </Section>
    </LegalLayout>
  );
}

const STORED = whatWeStoreSchema.parse(generated).tables;

export function WhatWeStorePage() {
  const groups = [...new Set(STORED.map((row) => row.group))];
  return (
    <LegalLayout
      title="What we store"
      intro="Every table in TishU's database, what it holds and how long it is kept. This page is generated from the database's own schema, so it can't fall behind."
    >
      {groups.map((group) => (
        <section key={group} className="flex flex-col gap-2.5" aria-labelledby={`group-${group}`}>
          <h2 id={`group-${group}`} className="text-lg font-bold">
            {group}
          </h2>
          <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
            {STORED.filter((row) => row.group === group).map((row, index) => (
              <div
                key={row.table}
                data-testid="stored-table"
                className={`flex flex-col gap-1 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
              >
                <div className="text-md font-semibold">{row.what}</div>
                <div className="text-sm text-secondary-foreground">Kept: {row.kept}</div>
                <details className="text-xs text-muted-foreground">
                  <summary className="min-h-11 cursor-pointer py-3">
                    Table <code>{row.table}</code>, {row.fields.length} fields
                  </summary>
                  <p className="pb-1 break-words">{row.fields.join(", ")}</p>
                </details>
              </div>
            ))}
          </div>
        </section>
      ))}
      <CookieStatement />
    </LegalLayout>
  );
}
