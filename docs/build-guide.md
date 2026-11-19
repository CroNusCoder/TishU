# TishU build guide (for Claude Code)

TishU is a management system for micro startups: teams of 2 to 15 people, often with interns, where
nobody has time to explain every task. The promise:

> A founder opens TishU and in one screen knows what is happening, who is stuck and what to do next.
> A new person can start useful work on day one without a call.

This file is the index. The steps live in `docs/phases/`. Progress lives in `docs/progress.md`.
Open only the phase file for the step you are working on.

## Phases

The product is launchable at the end of every phase. Do the phases in order; inside a phase do the steps
in order unless a step says it is parallel-safe.

| Phase | File | What exists when it is finished |
|---|---|---|
| 1 Core workspace | `phases/phase-1-core.md` | One team runs daily work: sign-in, project tree, tasks that teach, submit and review, check-ins, the map as home screen, inbox, landing page |
| 2 Stickiness | `phases/phase-2-stickiness.md` | Installable app, push, reminders, prompts, files, search, calendar, playbooks, skill map, certificates and portfolios, handover, backups |
| 3 Connector, rhythm, deep map | `phases/phase-3-connector-rhythm-map.md` | Claude connector for admins, weekly review, goals, decision log, shipped wall, map overlays and time travel, real-time updates, quick capture |
| 4 AI layer | `phases/phase-4-ai.md` | Type-a-sentence tasks, explain and translate, notes to tasks, pre-review, Ask on a task, risk radar, drafted updates |
| 5 Open to every team | `phases/phase-5-product.md` | Self-serve teams, email, more sign-in options, plans and billing, data controls, operator console, share links, template gallery, hiring pipeline |
| 6 Integrations | `phases/phase-6-integrations.md` | Public API and webhooks, GitHub, calendar feed, email-in, chat webhooks, connector for every member, the phone-app guide |
| 7 Quick Send rebuilt | `phases/phase-7-quick-send.md` | The public clipboard on its own domain with real encryption, files, and one-time secrets for teams. Parallel track: start any time after step 1.04 |

The eight product areas map to phases like this: map (1.15, 3.06, 3.07), tasks that teach (1.10–1.13, 4.03,
4.05, 6.02), people (1.05, 2.08–2.12, 5.12), rhythm (1.14, 3.02–3.05), AI (3.01, phase 4), capture and
integrations (3.09, phase 6), sharing outward (2.11, 5.10, 5.11), Quick Send (phase 7).

## Every step works the same way

1. Do the "You do first" items with the owner: tell them exactly what to run or click, then wait.
2. Read everything under "Read first", plus the "Fixed decisions" below.
3. Present a plan: files to create or change, packages to add, tests to write, and anything you would do
   differently from this guide and why. Wait for approval.
4. Build. Run the "Done when" checks and fix failures until all pass.
5. Report each "Done when" result with evidence (command output, test names, screenshot paths), then give
   the owner the "You check" list. Mark the step `[~]` in `docs/progress.md`.
6. When the owner says to commit: tick `[x]`, commit with the step's message, and suggest `/clear` then `/next`.

Every step also has these standing "Done when" items, even where not repeated:
`pnpm typecheck && pnpm lint && pnpm test` pass; new behaviour has tests; nothing was deployed and no
remote migration was run by you.

A step tagged **Needs:** depends on something outside the code (money, another company's approval, a
service account). Tell the owner at the start of the phase so they can begin early. If the owner says to
skip it, mark the step `[-]` in `docs/progress.md` with the reason and move on.

At the start of each phase after the first, begin with a short kickoff session: re-read the phase file,
compare it with what was actually built and learned, and propose edits to the steps before building any.

## When there is no design file

`docs/design/` covers the screens designed before this guide grew. For any screen without a design:

1. Build it from `packages/tokens` and the nearest existing design (same spacing, type, cards, tabs).
2. First build the screen with sample data only and save Playwright screenshots at 390 px and 1280 px,
   light and dark, in `tmp/`.
3. Show them to the owner and wait for approval before wiring real data.

Where a design disagrees with this guide, the guide wins. Build what the guide says and list the
difference in your report.

## Fixed decisions

These were decided with the owner. Do not reopen them inside a step; if one looks wrong, say so and stop.

1. **Sign-in is Google.** No team codes, member codes or pairing codes anywhere. An admin's invite list is
   the allowlist. Other sign-in methods arrive in step 5.03.
2. **A person is a `user`; their place in a team is a `member`.** One user can be a member of several teams.
3. **Five roles:** owner, admin, lead, member, guest. One function, `can(member, action, resource)` in
   `packages/shared`, decides every permission for both the API and the UI. The table is in step 1.07.
4. **Every team has its own timezone** (IANA name, default `Asia/Kolkata`). Times are UTC epoch
   milliseconds in the database. "Today", "this week", deadlines and schedules use the team's timezone.
   Never hard-code IST.
5. **Every row belongs to a team.** Every query filters by the session's team and by what the member may see.
   Never trust an id from the client on its own. A missing permission returns 404, not 403, for other teams' data.
6. **Quick Send is a separate Worker on a separate domain.** It never shares an origin, cookie or database
   with the app. The app only links to it.
7. **Guides live in TishU,** as markdown, linked to a project or a task. Rendered markdown is always sanitised.
8. **User-uploaded files are never served from the app's origin.** They are served from a separate files
   hostname, as downloads, except raster images. SVG and HTML are never displayed inline.
9. **Every public or unauthenticated endpoint is rate limited** before it is built into a feature (step 1.08).
   Never count requests with KV writes; the free plan allows very few.
10. **AI features call Anthropic's API from the Worker** behind a kill switch, a per-team monthly budget and
    per-person limits. Text written by users is passed as data, never as instructions. AI output is a draft
    that a person saves. Nothing is auto-approved, auto-assigned or auto-deleted by AI.
11. **The Claude connector is for owners and admins only** until step 6.06. It has no delete tools and no
    member-management tools.
12. **Stack:** pnpm workspaces + Turborepo; Hono on Cloudflare Workers; D1 + Drizzle; R2; KV; Durable Objects
    where a step says so; React + Vite + TypeScript, TanStack Router + Query, Tailwind + shadcn/ui.
13. **Budget default is the free tier.** Any step that needs paid infrastructure says so under **Needs:**.
14. **Anything that changes fast, check before you build:** Cloudflare limits and bindings, the MCP
    specification and SDKs, Claude model names, browser support for web APIs. Read the current official
    documentation at the start of the step and say what you found.

`docs/tech-plan.md` is background for the stack, limits and repo layout. Where it mentions codes, IST-only
times, two roles or Quick Send inside the app, it is out of date and this guide wins.

## If you already built steps from the older guide

The older guide had 25 steps numbered 01 to 25. They map to the new steps like this:

| Old | New | | Old | New | | Old | New |
|---|---|---|---|---|---|---|---|
| 01 | 1.01 | | 10 | 1.10 | | 19 | 1.14 |
| 02 | 1.02 | | 11 | 1.11 | | 20 | 2.08 |
| 03 | 1.03 | | 12 | 2.04 | | 21 | 2.09 |
| 04 | 7.01 | | 13 | 1.16 | | 22 | 2.06 |
| 05 | 1.04 | | 14 | 1.17 | | 23 | 2.07 |
| 06 | 1.05 | | 15 | 2.01 | | 24 | 2.13 |
| 07 | 1.06 | | 16 | 2.02 | | 25 | 2.14 |
| 08 | 1.07 | | 17 | 2.03 | | Gate A, B | Gate A, B |
| 09 | 1.09 | | 18 | 1.15 | | Gate C | Gate C |

For a step that was already built under the old guide, run a "bring up to date" session: read the new
step, list what the existing code is missing or does differently, and build only that. If old step 04 put
Quick Send inside the app, step 7.01 moves it out.

## Gates

A gate is a step where you stop building and check. Gates are in the phase files: A (security, before
anyone is invited), B (the owner's team uses it daily), C (ready for outside teams), D (outside teams
onboarded by hand), E (ready for strangers and payments).
