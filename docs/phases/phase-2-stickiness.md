# Phase 2 — Stickiness

**When this phase is finished:** TishU reaches people instead of waiting to be opened (installable, push,
reminders), holds the team's prompts and files, and looks after people from their first week to their last
day, including a certificate and portfolio they can show. It is backed up and ready for outside teams.

Start with a kickoff session: re-read this file against what Phase 1 actually built and propose edits.

---

### Step 2.01 · Make it installable
**Commit:** `feat: installable app`
**Read first:** tech-plan §7 (iPhone rules); Design: `Join.dc.html`.
**You do first:** none.
**Build:**
- vite-plugin-pwa: name TishU, `display: standalone`, colours from packages/tokens, icons generated from
  `docs/design/logo-mark.png` (including maskable and Apple touch icons).
- Service worker caches the app shell only, never API responses. A new version shows "Update available".
- Install button on Android and laptops; on iPhone Safari, Add to Home Screen steps instead.
- Check that Google sign-in completes inside the installed app on Android and iPhone and lands back in it.
**Done when:**
- [ ] a Lighthouse installability result shown to the owner
**You check:** install from Chrome on Android and from Safari on an iPhone (staging); both open without
browser bars and sign-in works from inside the installed app.

### Step 2.02 · Web push
**Commit:** `feat: web push`
**Read first:** tech-plan §7, §11 (CPU limit); step 1.17.
**You do first:** after Claude Code generates the VAPID keys, run the `wrangler secret put` commands you are given.
**Build:**
- VAPID key pair: public key into the web config; private key into `.dev.vars` and Wrangler secrets.
- Table `push_subscriptions` (session_id, member_id, endpoint, keys, created_at). `POST /api/devices` saves
  this browser's subscription for the session; sign-out, revoke and ended memberships delete it.
- `apps/worker/src/push.ts`: Web Push (aes128gcm + VAPID JWT) with WebCrypto only; delete subscriptions that
  return 404 or 410; cache the VAPID JWT.
- `notify()` also pushes inside `ctx.waitUntil`. Per-member settings: which kinds push, and quiet hours in
  the team timezone. Push text never includes more than the notification title.
- Service worker shows the notification; tapping opens its link.
- "Allow notifications" button on the welcome screen and in settings; never prompt on load.
**Done when:**
- [ ] push encryption tested against a known test vector
- [ ] measured CPU time for 1 push and for 15 pushes, compared with 10 ms; if 15 does not fit, send in batches
**You check:** on staging, assign a task to your second device and see the push on its lock screen.

### Step 2.03 · Reminders, daily summary and nudges
**Commit:** `feat: reminders, summary, nudges`
**Read first:** tech-plan §7, §11; fixed decision 4.
**You do first:** none.
**Build:**
- Table `reminders` (task_id, member_id, fire_at, kind, sent_at), index (fire_at, sent_at). Creating a task
  or changing its deadline or assignee rewrites its rows: 3 hours before by default, and at the deadline if not done.
- One cron trigger every 5 minutes. Each run: send due reminders and mark them sent; then for each team,
  using its own timezone, send the 9:00 summary and the 19:00 check-in nudge if that local time has just
  passed and it was not sent today; once per team day run `endInternships()` and tell owners about members
  still `invited` after 3 days. Table `cron_runs` records each run and each team-day job, so nothing sends twice.
- Admin dashboard warns when the last run is over 15 minutes old.
- Keep each run under the CPU limit: process in batches and stop early; the next run continues.
**Done when:**
- [ ] the cron handler tested on a fake clock for two teams in different timezones, across all jobs, with
      no double sends when a run is repeated
- [ ] the owner has been shown how to trigger the cron locally
**You check:** create a task due in 3 hours 10 minutes; a reminder should arrive within 15 minutes.

### Step 2.04 · Prompts
**Commit:** `feat: prompt library, versions, fill-in`
**Read first:** tech-plan §5; Design: `Prompts.dc.html`, `PromptDetail.dc.html`, `PromptFill.dc.html`.
**You do first:** none.
**Build:**
- Tables per tech-plan §5: prompts, prompt_versions (each edit makes a version with an optional note),
  prompt_answers. Restore an old version.
- Variables: anything in `{curly braces}` in the current version.
- Prompts live in Library beside guides: list with search and tag filters; detail with version history and
  Restore; Fill in & copy with an input per variable, a live preview with filled parts highlighted, and
  "Remember these answers".
- Tasks store the `prompt_version_id` they were assigned with; the New task prompt picker now works and the
  Prompt block appears on Task detail.
**Done when:**
- [ ] tests including variable parsing (repeated, unclosed, nested braces), restore, and the team setting
      that controls whether members may edit prompts
**You check:** add two real prompts you use and fill one in.

### Step 2.05 · Prompt results
**Commit:** `feat: prompt results`
**Read first:** steps 1.13 and 2.04.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- For each prompt version: how many tasks used it, how many were approved, how many were approved first time
  (from `reviews`), and the median number of review rounds. Computed by query, not stored.
- Prompt detail shows these numbers per version, with a plain note when fewer than 5 tasks used a version
  ("too few to judge").
- Library can sort prompts by first-time approval.
**Done when:**
- [ ] tests with seeded reviews for each number, including the too-few case
**You check:** none until real reviews exist.

### Step 2.06 · Attachments
**Commit:** `feat: attachments`
**Read first:** tech-plan §8, §11; fixed decision 8; Design: `TaskDetail.dc.html`.
**You do first:** connect `files.<domain>` and `files-staging.<domain>` to the Worker (Claude Code gives the clicks).
**Build:**
- `POST /api/tasks/:id/files` streams uploads into R2 at `team/<id>/task/<id>/<file id>`; max 25 MB.
  Allowed: PNG, JPEG, WebP, GIF, PDF, Office files, zip, plain text, markdown. Check the first bytes of the
  file as well as the declared type. SVG and HTML are refused.
- Files are downloaded only from the files hostname, through a short-lived signed URL the API issues after
  checking access. The files hostname serves no pages, sets no cookies and reads none.
- Responses from the files hostname: `Content-Disposition: attachment` for everything except the four
  raster image types; `X-Content-Type-Options: nosniff`; `Content-Security-Policy: sandbox; default-src 'none'`.
- Delete: uploader, or anyone who may edit the task. Per-team storage total kept on `teams` for step 5.04.
- Files block on Task detail, the paperclip in the comment box, and files on a submission.
**Done when:**
- [ ] tests: blocked across teams and projects, size limit, type check by content, an expired or altered
      signed URL refused, the app origin never serves file bytes
**You check:** attach a photo from your phone and a PDF from your laptop; open both.

### Step 2.07 · Search
**Commit:** `feat: search`
**Read first:** tech-plan §8; Design: `Search.dc.html`.
**You do first:** none.
**Build:**
- Migration creating the FTS5 table `search_index` (kind, ref_id, team_id, project_id, text) + a one-off backfill.
- Keep it updated when tasks, guides, prompts, comments, check-ins or file names are saved or archived.
- `GET /api/search?q=` with prefix matching and ranking, limited to what the member may see, grouped by type.
  A task key such as `KOV-42` jumps straight to that task.
- Search screen with matches highlighted; per-person rate limit.
**Done when:**
- [ ] tests including: a member cannot find anything from projects they are not on; another team's rows
      never appear even with a crafted query
**You check:** search for a word from a guide you wrote.

### Step 2.08 · Calendar and availability
**Commit:** `feat: calendar and availability`
**Read first:** Design: `Calendar.dc.html`; fixed decision 4.
**You do first:** none. Availability has no design: follow the no-design rule for that part.
**Build:**
- Month grid in the team timezone, Monday first; coloured dots per task (overdue, today, later, done); today
  outlined; tapping a day lists its tasks. date-fns, no calendar library.
- Table `unavailable_days` (member_id, from_day, to_day, reason label: exams / leave / other). A member sets
  their own; owners and admins can set anyone's. The reason is a label only; no free text.
- The calendar shades those days for the selected person. New task warns when the due date falls inside the
  assignee's unavailable days. The assignee picker shows "away until <date>".
- Reminders and nudges skip a member on their unavailable days.
**Done when:**
- [ ] tests including months that start or end mid-week, tasks near midnight in two timezones, the warning,
      and skipped nudges
**You check:** mark yourself away for two days and try to give yourself a task due then.

### Step 2.09 · Templates and playbooks
**Commit:** `feat: templates and playbooks`
**Read first:** tech-plan §5; Design: `Templates.dc.html`.
**You do first:** none.
**Build:**
- Owners, admins and leads create templates: title, steps (day offset, task title, description, checklist,
  default assignee or "the new person", optional guide and prompt), optional weekly repeat (weekday + time,
  team timezone).
- "Use template": pick a project and start date; create every task at once. The cron run creates repeating ones.
- A template can be marked as an onboarding playbook for a role. Add member gets an optional "Start with
  playbook" picker; the tasks are created when that member first signs in, dated from that day.
- Seed the three templates shown in the design plus one playbook, "First week: developer intern" (local seed only).
**Done when:**
- [ ] tests including repeat scheduling across weeks, day offsets that skip the person's unavailable days,
      and the playbook firing exactly once on first sign-in
**You check:** invite a test account with the playbook; sign in as them and see a first week of tasks.

### Step 2.10 · Skill map and assignee suggestions
**Commit:** `feat: skill map`
**Read first:** steps 1.10 and 1.13.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Tables `skills` (team_id, name) and `task_skills` (task_id, skill_id). Up to 5 skills per task, picked or
  created in New task and task edit. Templates carry skills too.
- A person's skill record = their approved tasks per skill, with first-time approvals counted. Computed by query.
- Team screen: each member's top skills and counts. A team-wide grid (people × skills) for owners, admins and leads.
- New task: when skills are chosen, suggest up to 3 assignees ranked by approved tasks in those skills, then
  by fewer open tasks; people who are away are marked. It is a suggestion only.
- A member sees their own record. Other members see only the top skills, not counts.
**Done when:**
- [ ] tests for the ranking, the away marker, and what each role can see
**You check:** tag five real tasks and look at the grid.

### Step 2.11 · Certificates, letters and portfolios
**Commit:** `feat: certificates and portfolios`
**Read first:** steps 1.13, 2.10; fixed decision 9.
**You do first:** give Claude Code the team's logo, the signatory's name and title, and the wording you want
on a certificate and on an experience letter. No design file: follow the no-design rule.
**Build:**
- Table `certificates`: id (ULID), public_id (128 random bits, URL-safe), team_id, member_id, kind
  (certificate / letter), role_title, from_day, to_day, summary_md, facts (JSON: tasks approved, first-time
  approvals, top skills, chosen task titles), issued_by, issued_at, revoked_at.
- Issue flow (owners and admins): pick the member → TishU fills the facts from real approved work → the
  admin edits the summary and chooses which task titles appear → preview → issue. Nothing is public before issue.
- Printable certificate and letter pages with a print stylesheet (A4), carrying a verify link and QR.
  Printing to PDF is done by the browser; no server PDF.
- Public page `/verify/<public_id>` (unauthenticated, rate limited): team name, person's name, role, dates,
  issue date and "valid" or "revoked". Nothing else. No email addresses anywhere public.
- Portfolio: a member may turn on a public page `/p/<handle>` listing their issued certificates and the task
  titles the admin approved for display. The member can turn it off at any time; an admin can hide any item.
  `noindex` unless the member allows indexing.
- Revoking a certificate makes its verify page say "revoked" and removes it from the portfolio.
- Public pages carry a small "Made with TishU" link.
**Done when:**
- [ ] tests: facts match seeded reviews; nothing is reachable before issue; a guessed or altered id returns
      404; revoke works; portfolio off means 404; a member of another team cannot issue
- [ ] screenshots of the printed certificate and letter approved by the owner
**You check:** issue a certificate to a test member, print it to PDF, scan the QR with your phone.

### Step 2.12 · Handover on exit
**Commit:** `feat: handover`
**Read first:** steps 1.05, 1.07, 2.03.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- 7 days before a member's end date, they and their lead get a "Wrap up" card: open tasks, tasks waiting
  for review, branches they own, and a handover note to write (markdown, saved on the member).
- When an owner or admin ends or revokes a member, a wizard lists their open tasks and owned branches and
  asks who takes each (one person for all, or one by one). Nothing is reassigned silently.
- After the end date, anything still unassigned goes to the branch owner and they are notified.
- The handover note stays readable by owners, admins and the leads of that person's branches.
- The wizard ends with "Issue certificate" (step 2.11).
**Done when:**
- [ ] tests for the 7-day card, each wizard path, the after-end-date fallback, and who can read the note
**You check:** end a test member who has three open tasks.

### Step 2.13 · Polish and accessibility
**Commit:** `fix: polish and accessibility`
**Read first:** every file in docs/design/.
**You do first:** none.
**Build:** compare every screen with the app at 390 and 1280, light and dark. Fix mismatches; add empty
states (no tasks, guides, prompts, notifications, check-ins), loading skeletons, plain-words error messages
that show the request id, a 404 page and visible keyboard focus. Run axe in Playwright on every route and
fix every serious issue.
**Done when:**
- [ ] typecheck, lint, test, e2e pass; axe reports no serious issues
- [ ] a before-and-after list for the owner
**You check:** use the whole app for ten minutes with the keyboard only.

### Step 2.14 · Load test, backups and runbook
**Commit:** `chore: load test, backups, runbook`
**Read first:** tech-plan §11, §13; current Cloudflare docs for D1 backups and Time Travel.
**You do first:** none.
**Build:**
- A small load script: 15 test members on staging, 10 minutes of normal use, under 10,000 requests in total
  (staging and production share the daily free limit). Report the slowest endpoints and D1 rows per request.
- A daily GitHub Action: `wrangler d1 export` of production into a private R2 bucket, keeping 30 days.
- `docs/runbook.md`: restore D1 with Time Travel, restore from an export, sign everyone out, rotate the VAPID
  keys and the Google client secret, what to do if every owner is locked out (re-run `admin:bootstrap` with
  a new email), what to do when the daily request limit is hit, how to take the app read-only.
**Done when:**
- [ ] load report written, with any endpoint over 50 D1 rows per request explained or fixed
**You check:** follow the runbook to restore staging to an hour ago and confirm the data went back.

### Gate C · Ready for outside teams
**Commit:** `chore: gate C review`
**Read first:** `docs/build-guide.md`; tech-plan §12; every step in Phases 1 and 2.
**You do first:** none.
**Build:** a table of every step in Phases 1 and 2 and every security item: done or missing, where it
lives, the test that covers it. Re-run Gate A's checks against everything added since, with special care
for the public pages (waitlist, verify, portfolio) and file downloads. Don't change code in this step; list
the fixes needed and wait.
**Done when:**
- [ ] the table is complete and the owner has decided what to fix first
**You check:** fix the gaps with `/step` sessions, then tag `v1.0.0`.
