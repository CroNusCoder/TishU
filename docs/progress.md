# TishU progress

`[ ]` not started · `[~]` built, waiting for the owner's check · `[x]` committed · `[-]` skipped (say why)

`/next` picks the first step below that is not `[x]` or `[-]`. Phase 7 is a parallel track: start it any time after 1.04 by naming a 7.xx step. Sub-steps ending in `a` come from `docs/phases/additions-dec-12.md` and are built with their parent step.


## Phase 1 — Core workspace
File: `docs/phases/phase-1-core.md`

- [x] 1.01 · Scaffold the monorepo
- [x] 1.02 · Database, schema and seed data
- [~] 1.03 · Design tokens and the app shell
  - [~] 1.03a · Near-black primary buttons
- [~] 1.04 · Deploys, domain and logs
- [~] 1.05 · Members, roles and invites
- [x] 1.06 · Google sign-in, sessions and the first owner
- [x] 1.07 · Devices, revoke and the permission table
- [x] 1.08 · Rate limits and request guards
- [x] 1.09 · The project tree
- [x] Gate A · Before anyone is invited: review in docs/security-gate-a.md; fixed a duplicate "joined" record when two accounts sign in at once; guests wait for 5.10; your phone check on staging is still to do
- [x] 1.10 · Tasks API: numbers like KOV-42 (also by key), reviewer, "what done looks like", audit rows, Home in the team's timezone; plan in docs/plans/1.10.md
- [x] 1.11 · Task screens
- [x] 1.12 · Guides
- [x] 1.13 · Submit and review
- [x] 1.14 · Daily check-ins
- [x] 1.15 · The map as the home screen
- [x] 1.16 · Cheap live updates
- [x] 1.17 · Notification inbox (deadline-changed notice, old assignee told, grouped by team day; staging check is the founder's)
- [x] 1.18 · Landing page and waitlist
- [ ] Gate B · The team uses it every day

## Phase 2 — Stickiness
File: `docs/phases/phase-2-stickiness.md`

- [x] 2.01 · Make it installable
- [x] 2.02 · Web push
- [x] 2.03 · Reminders, daily summary and nudges
- [x] 2.04 · Prompts
- [x] 2.05 · Prompt results
- [x] 2.06 · Attachments
- [x] 2.07 · Search
- [x] 2.08 · Calendar and availability
- [x] 2.09 · Templates and playbooks
- [x] 2.10 · Skill map and assignee suggestions
- [x] 2.11 · Certificates, letters and portfolios
- [x] 2.12 · Handover on exit
- [x] 2.13 · Polish and accessibility
- [x] 2.14 · Load test, backups and runbook
- [~] Gate C · Ready for outside teams: review in docs/security-gate-c.md; no cross-team or signed-out leaks found; small gaps fixed (G1–G3, G5–G8); Quick Send moves out in 7.01; your call on waiting for Gate B

## Phase 3 — Connector, rhythm and the deep map
File: `docs/phases/phase-3-connector-rhythm-map.md`

- [x] 3.01 · The Claude connector for owners and admins
- [x] 3.02 · Weekly review
- [x] 3.03 · Goals
- [x] 3.04 · Decision log
- [x] 3.05 · Shipped wall and streaks
- [x] 3.06 · Map overlays
- [x] 3.07 · Map time travel
- [x] 3.08 · Real-time updates
- [x] 3.09 · Quick capture and share-to-TishU
- [x] 3.10 · Shortcuts, command palette and saved views
- [ ] Gate D · Outside teams, onboarded by hand

## Phase 4 — AI layer
File: `docs/phases/phase-4-ai.md`

- [x] 4.01 · AI foundation: client, budgets and kill switch
- [x] 4.02 · Tasks from a sentence
- [x] 4.03 · Explain simply, and translate
- [x] 4.04 · Notes to tasks
- [x] 4.05 · Pre-review of submitted work
- [x] 4.06 · Ask on a task
- [x] 4.07 · Risk radar
- [x] 4.08 · Drafted weekly and investor updates

## Phase 5 — Open to every team
File: `docs/phases/phase-5-product.md`

- [x] 5.01 · Self-serve teams and the team switcher
- [x] 5.02 · Email: invites and digests
- [x] 5.03 · More ways to sign in
- [x] 5.04 · Plans, limits and usage
- [x] 5.05 · Billing
- [x] 5.06 · Data controls and legal pages
- [x] 5.07 · Operator console
- [x] 5.08 · Monitoring and alerts
- [x] 5.09 · Scale check (the staging run with 300 teams is the founder's: docs/scale.md)
- [ ] 5.10 · Share links and guests
- [ ] 5.11 · Public template gallery
- [ ] 5.12 · Hiring pipeline with trial tasks
- [ ] Gate E · Ready for strangers and payments

## Phase 6 — Integrations
File: `docs/phases/phase-6-integrations.md`

- [ ] 6.01 · Public API, access tokens and webhooks
- [ ] 6.02 · GitHub
- [ ] 6.03 · Calendar feed
- [ ] 6.04 · Email in
- [ ] 6.05 · Chat notifications
- [ ] 6.06 · The connector for every member
- [ ] 6.07 · The phone app guide

## Phase 7 — Quick Send rebuilt
File: `docs/phases/phase-7-quick-send.md`

- [ ] 7.01 · Quick Send as its own Worker
- [ ] 7.02 · Limits and guards
- [ ] 7.03 · Read once, for real
  - [ ] 7.03a · Expiry countdown
- [ ] 7.04 · Receive-first with a QR code
- [ ] 7.05 · Public-computer hygiene
  - [ ] 7.05a · Blur until Reveal
- [ ] 7.06 · Files and images
- [ ] 7.07 · One-time secrets for teams
  - [ ] 7.07a · Optional PIN
- [ ] 7.08 · The front door
  - [ ] 7.08a · Recent sends list

## Notes
<!-- Claude: add one line per step for decisions or deviations worth remembering, newest last. Notes from the older guide are in git history. -->
- 1.01: brought up to date: 57 version ranges pinned to the lockfile's versions (nothing installed changed) and `saveExact` set; the extra root scripts stay and are listed in CLAUDE.md; no health page, as the real app replaced it.
- 1.02: migration 0005 only adds (users, team slug/prefix/timezone/settings/task_seq, members.user_id, projects.owner_member_id, task number/done example/reviewer, audit source and targets); roles, statuses, sessions, renames and dropping codes wait for the steps that rewrite that code (1.05–1.13). Added columns stay nullable in the database, since rebuilding `teams` on D1 would cascade-delete everything. Unique (team, email) waits for 1.05. Weeks start on Monday. `CACHE` KV exists locally and on staging; production's comes in 1.04.
- 1.03: one sidebar everywhere (Admin section for admins, not a separate admin sidebar); Library page holds Prompts and Templates; Quick Send stays a sidebar Tools link until 7.08. 1.03a near-black `button` tokens, AA checked in unit tests; brand blue kept only for three state markers. E2e now runs in CI on every PR (no browser can be installed in the build session). Differences from the designs: `docs/plans/1.03.md`.
- 1.04: request id via `nodejs_als`; errors `{ error, message, requestId }` (code kept for the app); logs only through `lib/log.ts` (enforced by test); deploy config check stops production until its `CACHE` KV exists; actionlint job in CI; custom domains go in `wrangler.jsonc` once named. Plan: `docs/plans/1.04.md`.
- 1.05: five roles (admin→owner for the earliest, member→lead, intern→member); invites by email, unique per team; no codes; non-managers get 404; `ended` status from the cron; restore returns the previous status; dev sign-in only on `local`; `team_code` column kept unused until 1.06. Merge with 1.06, since off `local` nobody can sign in until Google. Plan and Admin.dc.html differences: `docs/plans/1.05.md`.
- 1.06: Google redirect sign-in with PKCE, state and nonce in one 10-minute cookie; sessions belong to a user and open in one team (`current_team_id`); invited members link on first verified sign-in, never re-linked; "Not invited" screen; `team_code` dropped (migration 0007 rebuilds `sessions`, so everyone signs in again once); local stand-in Google when `GOOGLE_CLIENT_ID=fake`. Plan and Join.dc.html differences: `docs/plans/1.06.md`.
- 1.07: one `can()` table in shared for the API and the UI; own branches for leads (`owner_member_id` and below); settings renamed to `members_can_*` plus `members_can_write_guides`; devices are sessions with a label, listed on Team with Sign out and Sign out everywhere else; pairing codes and `CODE_PEPPER` removed (migration 0008); one-owner warning on Members. Plan, decisions and Team.dc.html differences: `docs/plans/1.07.md`.
- 1.08: Workers rate-limiting binding (per address on every API call, stricter per address when signed out, per session when signed in), 429 with Retry-After; security headers on every API answer, HSTS off `local`; body limit kept at 256 KB; older D1 throttles kept. Founder checks the binding is on their plan at first deploy. Plan: `docs/plans/1.08.md`.
- 1.09: tree nodes carry `ownerMemberId` and `canManage`; "In charge" picker and `GET /api/projects/owners`; leads use the Projects screen for their own branches (other rows read-only, no top level); guests see only their projects; audit rows for project changes; counts still roll up in the Worker (fewer rows than a recursive query). Plan: `docs/plans/1.09.md`.
- 1.13: statuses `submitted` and `changes_requested`; `submissions` and `reviews` tables (migration 0011, adds only); no reviewer means no loop; only the assignee hands in, the named reviewer (any role but guest) or a manager answers; one shared `canMoveStatus` rule; `accepted_first_time` fixed by the first approval; handed-in work stops reminders; https-only links, never fetched; Home To review; Home rows budget 110. Plan: `docs/plans/1.13.md`.
- 1.14: team-timezone day; columns `is_blocked`, `resolved_by`, `resolved_at`, `updated_at` (migration 0012, adds only, back-fills flags); text columns keep their names and stay plain text; expected = active leads and members, counted only among people the viewer may see; flags go to owners, admins and branch leads, who can Mark resolved (`resolve_blocked`, audited); unblocked post clears flags; cron uses each team's day; Home rows budget 125. Plan: `docs/plans/1.14.md`.
- 1.15: `health()` in shared with reasons and roll-up; tree API adds health, owner, next deadline, to-review, one-person-only (migration 0013 index); members see only their projects and the branches above (`see_whole_map` in `can()`, guide over tech-plan §10); owners, admins and leads open on the map via `/?from=start`; map deadlines in the team timezone. Plan: `docs/plans/1.15.md`.
- 1.16: poll and endpoint already existed; focus refetch now goes through the change poll only (others off); rows measured on the seeded team: poll 3 (one statement, the session check), Home 59–66, map 117–153. Plan: `docs/plans/1.16.md`.
