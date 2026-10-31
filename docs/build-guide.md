# TishU web build guide (for Claude Code)

25 steps and 3 gates in order. One step per session. Progress lives in `docs/progress.md`.

**Every step works the same way:**
1. Do the "You do first" items with the owner: tell them exactly what to run or click, then wait.
2. Read everything under "Read first".
3. Present a plan: files to create or change, packages to add, tests to write, and anything you would do
   differently from this guide and why. Wait for approval.
4. Build. Run the "Done when" checks and fix failures until all pass.
5. Report each "Done when" result with evidence (command output, test names, screenshot paths),
   then give the owner the "You check" list. Mark the step `[~]` in `docs/progress.md`.
6. When the owner says to commit: tick `[x]`, commit with the step's message, and suggest `/clear` then `/next`.

"Design:" names files in `docs/design/` (see its README). `tmp/` is gitignored and holds screenshots.

---

## Week 1 — Foundation

Goal: an empty TishU shell and Quick Send running on staging, deployed automatically from GitHub.

### Step 01 · Scaffold the monorepo
**Commit:** `chore: scaffold monorepo`
**Read first:** CLAUDE.md; tech-plan §4 Stack, §13 Repo.
**You do first:** none. (Node 22+ and `corepack enable` are already done.)
**Build:**
- pnpm workspaces + Turborepo with apps/worker, apps/web, packages/shared, packages/tokens.
- apps/worker: Hono on Cloudflare Workers; `GET /api/health` → `{ ok: true }`; `wrangler.jsonc` serving
  apps/web's build as static assets for every non-`/api` path (SPA fallback to index.html).
- apps/web: React + Vite + TypeScript, Tailwind, shadcn/ui, TanStack Router + Query; one page that calls
  `/api/health` and shows the result. Vite dev server proxies `/api` to the local Worker.
- Root scripts exactly as listed under Commands in CLAUDE.md (`db:*` and `e2e` may be stubs until later).
- Vitest in apps/worker with a test for `/api/health`. ESLint + Prettier. TypeScript strict everywhere.
- `.gitignore` already exists; extend it if needed.
- Use current stable versions of everything.
**Done when:**
- [ ] `pnpm install && pnpm typecheck && pnpm lint && pnpm test` all pass
- [ ] `pnpm dev` serves a page on localhost that shows the health result
**You check:** open the page in your browser.

### Step 02 · Database, schema and seed data
**Commit:** `feat(db): schema, first migration, seed`
**Read first:** tech-plan §5 Data model.
**You do first:** run `npx wrangler login` inside apps/worker (it opens a browser).
**Build:**
- With wrangler, create D1, R2 and KV for local dev and for a `staging` environment. Bindings: `DB`,
  `FILES`, `CLIPS`. Creating resources is fine; do not run remote migrations.
- `apps/worker/src/db/schema.ts` in Drizzle for every table in §5 except `search_index` (Step 23).
- Indexes: tasks (assignee_id, due_at), tasks (project_id, status), notifications (member_id, read_at),
  sessions (token_hash), member_codes (code_hash), reminders (fire_at, sent_at).
- First migration, applied to the LOCAL database only.
- `pnpm db:seed` (local only): the Kovaan team, an admin "Owner", the project tree KovaanOS → Labs →
  Coding Lab (live), Electronics Lab (building), Language Lab (building), AI & Data Science Lab (planned),
  Commerce & Finance Lab (planned); plus Contest portal (live) and Website & content; 3 fake interns and
  5 sample tasks across them.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] a query against the local DB lists the project tree (show the command and output)
- [ ] you listed every place you departed from §5 and why
**You check:** read the schema file once; it is the foundation for everything after.

### Step 03 · Design tokens and the app shell
**Commit:** `feat(web): tokens and app shell`
**Read first:** docs/design/README.md; Design: `Main.dc.html`, `MainDark.dc.html`, `Desktop.dc.html`, `Admin.dc.html`.
**You do first:** none.
**Build:**
- packages/tokens: colours (light and dark), radius, spacing and type as CSS variables + a Tailwind preset.
  Light values from the designs: background `#FBFBFA`, surface `#FFFFFF`, text `#37352F`, muted `#73726E`,
  border `#EBEBEA`, accent `#2B66C2`, red `#B42318`/`#FBEDEC`, orange `#B54708`/`#FBF0E4`,
  green `#1F7A45`/`#EDF3EC`. Dark values from `MainDark.dc.html`. Font: Inter (+ JetBrains Mono for prompts).
- apps/web shell: bottom tabs (Home, Prompts, Tasks, Send, Team) under 768px; left sidebar at 768px and up
  (as in `Desktop.dc.html`); System / Light / Dark switch saved in localStorage; the logo from
  `docs/design/logo-mark.png` copied into the app's public folder.
- An empty route for each tab plus `/join` and `/admin`.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] Playwright screenshots of the shell at 390px and 1280px, light and dark, saved in `tmp/`
- [ ] a written list of where the shell differs from the designs
**You check:** open the four screenshots; resize a real browser; switch to dark mode.

### Step 04 · Move Quick Send in
**Commit:** `feat: Quick Send in the new app`
**Read first:** `docs/quick-send-worker.js`; Design: `QuickSend.dc.html`.
**You do first:** none.
**Build:**
- API: `PUT`, `GET`, `DELETE /api/clip/:id` in apps/worker/src/routes/quicksend.ts on the `CLIPS` binding,
  with the same id format, size limit, expiry options (5 min / 1 h / 24 h) and delete-on-open behaviour.
- Web: `/send` with Send and Receive tabs in the new design, keeping the same in-browser encryption
  (6-character code from the same alphabet, PBKDF2 + AES-GCM, SHA-256 hashed id) and the `/#CODE` link.
- Keep a strict Content-Security-Policy for the app (no third-party scripts).
- Quick Send needs no sign-in and must never read or write team data.
**Done when:**
- [ ] typecheck, lint, test pass, including API tests: save, read once, second read 404, bad input, invalid expiry
- [ ] a Playwright test sends in one page and receives in another
**You check:** send from a phone-width window, open it in another browser, confirm a second open fails.

### Step 05 · Automatic deploys to staging and production
**Commit:** `ci: staging and production deploys`
**Read first:** tech-plan §13.
**You do first:** create the empty GitHub repo and push the current commits (tell the owner the commands).
**Build:**
- Wrangler environments `staging` and `production`, each with its own D1, R2 and KV (create production
  resources now; still no remote migrations from your machine).
- GitHub Actions: on push to `main` → install, typecheck, lint, test, build, apply D1 migrations to staging,
  deploy staging. On a `v*` tag → the same for production.
- Tell the owner exactly which Cloudflare API token permissions and which GitHub secrets to create.
- Do not deploy anything yourself.
**Done when:**
- [ ] workflow file passes `actionlint` (or a careful review if actionlint isn't available)
- [ ] the owner has the token permissions and secrets list
**You check:** add the secrets, push, watch the Action go green, open the staging URL, try Quick Send there.

---

## Week 2 — Sign-in and team

Goal: an intern can join with two codes, and every API call knows who they are and what they may see.
Go slowly this week. Every rule needs a test.

### Step 06 · Members and member codes
**Commit:** `feat(auth): members and member codes`
**Read first:** tech-plan §6 Sign-in, §12 Security; Design: `Admin.dc.html`.
**You do first:** none.
**Build:**
- Admin-only API: add member (name, role, projects, end date, optional email), list members, regenerate code, revoke.
- Member codes per §6: 8 characters from the 31-letter alphabet, shown as `XXXX-XXXX`, stored only as
  HMAC-SHA-256 with `CODE_PEPPER` (in `.dev.vars` locally), single use, 48-hour default expiry.
- Team code per team (e.g. `KOVAAN-4821`).
- The laptop Members page from `Admin.dc.html`: table, Add member panel, the two codes and the ready-to-copy message.
- `audit_log` rows for add, regenerate, revoke.
- A temporary dev-only sign-in as the seeded admin, enabled only when `ENVIRONMENT=local` (removed in Step 07).
**Done when:**
- [ ] typecheck, lint, test pass, with tests for: code format, only the hash stored, expiry, single use,
      non-admin gets 403, audit rows written
**You check:** add a test member locally; confirm the database holds a hash, not the code.

### Step 07 · Join, sessions and the first admin
**Commit:** `feat(auth): join, sessions, middleware`
**Read first:** tech-plan §6, §12; Design: `Join.dc.html`.
**You do first:** none.
**Build:**
- `POST /api/join { teamCode, memberCode }`: verify, mark the code used, start a session.
- Sessions per §6: 256-bit token, only SHA-256 stored, HttpOnly + Secure + SameSite=Lax cookie, 90-day
  sliding expiry capped at the member's end date. Also accept `Authorization: Bearer <token>`.
- Auth middleware on every `/api` route except `/api/join`, `/api/pair`, `/api/clip/*`, `/api/health`;
  it puts member, team and allowed project ids on the request context.
- Join throttle in D1: 5 failures per IP per 15 minutes, 20 per team code per hour.
- On every write: check `Origin` against the app's own origin, require `application/json`.
- Join screen and welcome screen from `Join.dc.html` (leave the notifications button for Step 16).
- `pnpm admin:bootstrap --env <staging|production>`: creates the team and the first admin in that environment
  and prints the team code and a one-time admin member code. Only the owner runs it.
- Remove the dev-only sign-in from Step 06.
**Done when:**
- [ ] typecheck, lint, test pass, with a test for every rule above
- [ ] a test proves a member of team A gets 404 on team B's task and project
**You check:** join locally in a private window with a fresh code; the same code fails the second time.

### Step 08 · Devices, revoke, roles and project access
**Commit:** `feat(auth): pairing, revoke, roles`
**Read first:** tech-plan §6 (the "Who can" table); Design: `Team.dc.html`.
**You do first:** none.
**Build:**
- Add a device: a signed-in device creates a 6-digit pairing code (5 minutes, hashed, single use) shown with
  a QR; `POST /api/pair` on the new device starts its own session.
- Revoke deletes all of a member's sessions (and later push subscriptions); Regenerate issues a new code.
- Team settings: interns may add/edit prompts (default on) and create tasks for others (default off).
  Enforced in the API.
- `project_access`: members see only assigned projects; admins see all.
- `endInternships()` signs out members past their end date (Step 17 schedules it).
- The Team screen from `Team.dc.html` (notification settings come in Week 4).
**Done when:**
- [ ] typecheck, lint, test pass, with a test for every row of the "Who can" table
**You check:** pair a second browser using the code from the first; revoke yourself; both are signed out.

### Step 09 · The project tree
**Commit:** `feat: project tree`
**Read first:** tech-plan §10; Design: `MapDesktop.dc.html` (for the data it needs).
**You do first:** none.
**Build:**
- Admin CRUD for projects: name, parent, status (live / building / planned), sort order, archive.
- `GET /api/projects/tree`: the tree this member may see, with open, overdue and done task counts per
  branch from one recursive SQL query.
- A plain admin screen to add, rename, move and archive projects. (The map UI is Step 18.)
**Done when:**
- [ ] typecheck, lint, test pass, including tree counts and access filtering
**You check:** build the real KovaanOS tree on staging after deploying.

### Gate A · Before interns get codes
**Commit:** `test: security gate A`
**Read first:** tech-plan §12.
**You do first:** none.
**Build:** act as a security reviewer. For every checklist item in §12 that touches sign-in, sessions or
access: point to the code and the test that cover it, or report it missing. Try to break each one.
Write a failing test for every gap, then fix it.
**Done when:**
- [ ] a table of item → code → test, with no gaps left
- [ ] typecheck, lint, test pass
**You check:** if you have the domain, connect it to production now. Push to staging and try joining on your
phone. Then tag `v0.1.0`, run `pnpm admin:bootstrap --env production`, join as admin, and add the interns.

---

## Week 3 — Tasks and prompts

Goal: the team runs its real work in TishU.

### Step 10 · Tasks API
**Commit:** `feat(api): tasks, checklist, comments`
**Read first:** tech-plan §5, §6, §9.
**You do first:** none.
**Build:**
- Create, read, update and archive tasks; list with filters (mine or everyone, status, project, due before).
- Checklist items; comments with @mentions matched to team members and saved in `mentions`.
- `GET /api/home`: overdue, due today (IST) and due this week, for the signed-in member.
- Every write updates `teams.changed_at`.
- Interns can only create tasks for others when the team setting allows it.
**Done when:**
- [ ] typecheck, lint, test pass, including permissions, IST day boundaries (a task due 23:30 IST belongs
      to that day), and @mention parsing
**You check:** nothing visible yet; skim the test names.

### Step 11 · Task screens
**Commit:** `feat(web): home and task screens`
**Read first:** Design: `Main.dc.html`, `Tasks.dc.html`, `Desktop.dc.html`, `TaskDetail.dc.html`, `NewTask.dc.html`.
**You do first:** none.
**Build:**
- Home: due-soon counts and lists (placeholder slot for the check-in card).
- Tasks: To do / In progress / Done tabs; the laptop board.
- Task detail: properties, checklist with progress bar, comments with an @mention picker; Files block says "Coming soon".
- New task: assignee chips, IST date + time with quick picks, prompt picker (empty until Step 12), priority.
- TanStack Query with optimistic updates for ticking items and changing status.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] Playwright: admin creates a task → it appears on the intern's Home → intern ticks an item and replies with an @mention
- [ ] screenshots at 390 and 1280 wide in `tmp/`, compared with the designs
**You check:** do the same flow by hand on your phone against staging.

### Step 12 · Prompts
**Commit:** `feat: prompt library, versions, fill-in`
**Read first:** tech-plan §5; Design: `Prompts.dc.html`, `PromptDetail.dc.html`, `PromptFill.dc.html`.
**You do first:** none.
**Build:**
- API: prompts, prompt_versions (each edit makes a version with an optional note), restore an old version,
  prompt_answers.
- Variables: anything in `{curly braces}` in the current version.
- Screens: library with search and tag filters; detail with version history and Restore; Fill in & copy
  with an input per variable, a live preview with filled parts highlighted, and "Remember these answers".
- Tasks store the `prompt_version_id` they were assigned with; New task's prompt picker now works.
**Done when:**
- [ ] typecheck, lint, test pass, including variable parsing (repeated, unclosed, nested braces) and restore
**You check:** add two real prompts you use with interns and fill one in.

### Step 13 · Cheap live updates
**Commit:** `perf: change polling`
**Read first:** tech-plan §9, §11.
**You do first:** none.
**Build:**
- `GET /api/changes?since=<ms>` reads only `teams.changed_at` and returns `{ changed, now }`.
- The web app polls it every 30 seconds while the tab is visible and invalidates TanStack Query caches only
  when something changed; refetch on window focus too.
- Measure D1 rows read by one poll and by loading Home.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] reported numbers: rows read per poll (target 1) and per Home load (target under 100); fix indexes if not
**You check:** open TishU in two browsers; a change in one shows in the other within 30 seconds.

### Gate B · The team uses it every day
**Commit:** `fix: first-week feedback`
**Read first:** the owner's feedback list.
**You do first:** the owner uses TishU for real work for 2–3 days, then pastes a list of friction points.
**Build:** group the feedback, present fixes smallest first, wait for approval, then fix them.
**Done when:**
- [ ] each feedback item is fixed, deferred with a reason, or rejected with a reason
- [ ] typecheck, lint, test pass

---

## Week 4 — Notifications

Goal: assignments, mentions and deadlines reach people as an inbox entry and a push. Push needs HTTPS,
so real push testing happens on staging.

### Step 14 · Inbox
**Commit:** `feat: notification inbox`
**Read first:** tech-plan §7; Design: `Notifications.dc.html`, `Main.dc.html` (bell).
**You do first:** none.
**Build:**
- `notify(memberIds, kind, title, body, link)` writes notification rows; call it for every "Right away" event.
- `GET /api/notifications` grouped by day; mark one or all read; unread count.
- Notifications screen with All / Deadlines / Updates filters; bell badge.
**Done when:**
- [ ] typecheck, lint, test pass: each event reaches the right people; nobody is notified of their own action

### Step 15 · Make it installable
**Commit:** `feat: installable app`
**Read first:** tech-plan §7 (iPhone rules); Design: `Join.dc.html`.
**You do first:** none.
**Build:**
- vite-plugin-pwa: name TishU, `display: standalone`, colours from packages/tokens, icons generated from
  `docs/design/logo-mark.png` (including maskable and Apple touch icons).
- Service worker caches the app shell only, never API responses.
- Install button on Android and laptops; on iPhone Safari, Add to Home Screen steps instead.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] a Lighthouse installability result shown to the owner
**You check:** install from Chrome on Android and from Safari on an iPhone (staging); both open without browser bars.

### Step 16 · Web push
**Commit:** `feat: web push`
**Read first:** tech-plan §7, §11 (CPU limit).
**You do first:** after you generate the VAPID keys, run the `wrangler secret put` commands you are given.
**Build:**
- Generate a VAPID key pair: public key into the web config; private key into `.dev.vars` locally and the
  exact `wrangler secret put` commands for staging and production.
- `POST /api/devices` saves this browser's subscription for the session; sign-out and revoke delete it.
- `apps/worker/src/push.ts`: Web Push (aes128gcm + VAPID JWT) with WebCrypto only; delete subscriptions
  that return 404 or 410; cache the VAPID JWT.
- `notify()` also pushes inside `ctx.waitUntil`, respecting quiet hours.
- Service worker shows the notification; tapping opens its link.
- "Allow notifications" button on the welcome screen and in settings; never prompt on load.
**Done when:**
- [ ] typecheck, lint, test pass (push encryption tested against a known test vector)
- [ ] measured CPU time for 1 push and for 15 pushes, compared with 10 ms
**You check:** on staging, assign a task to your second device and see the push on its lock screen.

### Step 17 · Scheduled reminders
**Commit:** `feat: reminders, summary, nudges`
**Read first:** tech-plan §7, §11.
**You do first:** none.
**Build:**
- Creating a task or changing its deadline or assignee rewrites its `reminders` rows (3 hours before by
  default; at the deadline if not done).
- One cron trigger every 5 minutes: send due reminders and mark them sent; at 03:30 UTC the 9 AM IST summary;
  at 13:30 UTC the 7 PM check-in nudge; once a day `endInternships()` and the unused-code warning.
  Save the run time in `cron_runs`.
- Admin dashboard warns when the last run is over 15 minutes old.
- Keep each cron run under the CPU limit: batch work and stop early if needed; the next run continues.
**Done when:**
- [ ] typecheck, lint, test pass, with the cron handler tested on a fake clock across all three windows
- [ ] the owner has been shown how to trigger the cron locally
**You check:** create a task due in 3 hours 10 minutes; a reminder should arrive within 15 minutes.

---

## Week 5 — Map and team rhythm

Goal: the whole of KovaanOS on one map, and a daily check-in habit. Steps 20 and 21 are self-contained
and can be handed to an intern on a branch.

### Step 18 · Project map
**Commit:** `feat: project map`
**Read first:** tech-plan §10; Design: `MapDesktop.dc.html`, `Map.dc.html`.
**You do first:** none.
**Build:**
- Laptop: React Flow + dagre wired tree from `/api/projects/tree`; each node shows status, people and the
  next deadline in colour; clicking opens the side panel (breadcrumb, open/overdue/done counts, people with
  open task counts, today's check-ins once Step 19 exists, task list, "Assign a task here").
- Phone: the fold-open list with connecting lines; an opened project lists its tasks.
- Admins can drag to reorder siblings (saves sort); interns can't.
**Done when:**
- [ ] typecheck, lint, test pass
- [ ] screenshots at 1280 and 390 in `tmp/` compared with the designs

### Step 19 · Daily check-ins
**Commit:** `feat: daily check-ins`
**Read first:** tech-plan §5; Design: `CheckIn.dc.html`, `Main.dc.html` (card), `MapDesktop.dc.html` (panel).
**You do first:** none.
**Build:**
- One check-in per person per IST day: project, done, blocked, tomorrow; editable until midnight IST.
- Home card: posted count and anyone blocked.
- A blocked check-in notifies admins right away.
- Today's team feed with a row for anyone who hasn't posted.
- Check-ins appear in the map side panel for their project.
**Done when:**
- [ ] typecheck, lint, test pass, including the IST day boundary

### Step 20 · Calendar
**Commit:** `feat: calendar`
**Read first:** Design: `Calendar.dc.html`.
**You do first:** none.
**Build:** month grid in IST, Monday first; coloured dots per task (overdue, today, later, done); today
outlined; tapping a day lists its tasks. date-fns, no calendar library.
**Done when:**
- [ ] typecheck, lint, test pass, including months that start or end mid-week and tasks near IST/UTC midnight

### Step 21 · Templates
**Commit:** `feat: task templates`
**Read first:** tech-plan §5; Design: `Templates.dc.html`.
**You do first:** none.
**Build:**
- Admin creates templates: title, steps (day offset, task title, default assignee, optional prompt),
  optional weekly repeat (weekday + time, IST).
- "Use template": pick a project and start date; create every task at once.
- The cron run creates repeating ones.
- Seed the three templates shown in the design (local seed only).
**Done when:**
- [ ] typecheck, lint, test pass, including repeat scheduling across weeks

---

## Week 6 — Files, search, polish and launch

Goal: every web screen in the designs is live, backups run weekly, and a restore has been tested.

### Step 22 · Attachments
**Commit:** `feat: attachments`
**Read first:** tech-plan §8, §11; Design: `TaskDetail.dc.html`.
**You do first:** none.
**Build:**
- `POST /api/tasks/:id/files` streams uploads into R2 at `team/<id>/task/<id>/<file id>`; max 25 MB;
  images, PDF, Office files, zip, text.
- `GET /api/files/:id` checks access, then streams with the right type; non-images download as attachments.
- Delete: uploader or admin.
- Files block on Task detail and the paperclip in the comment box.
**Done when:**
- [ ] typecheck, lint, test pass: blocked across teams and projects, size limit, type check

### Step 23 · Search
**Commit:** `feat: search`
**Read first:** tech-plan §8; Design: `Search.dc.html`.
**You do first:** none.
**Build:**
- Migration creating the FTS5 table `search_index` (kind, ref_id, team_id, project_id, text) + a one-off backfill.
- Keep it updated when tasks, prompts, comments, check-ins or files are saved or archived.
- `GET /api/search?q=` with prefix matching and ranking, limited to what the member may see, grouped by type.
- Search screen with matches highlighted; per-person rate limit.
**Done when:**
- [ ] typecheck, lint, test pass, including: an intern can't find tasks from projects they aren't on

### Step 24 · Polish and accessibility
**Commit:** `fix: polish and accessibility`
**Read first:** every file in docs/design/.
**You do first:** none.
**Build:** compare every screen with the app at 390 and 1280, light and dark. Fix mismatches; add empty
states (no tasks, prompts, notifications), loading skeletons, plain-words error messages, a 404 page and
visible keyboard focus. Run axe in Playwright and fix every serious issue.
**Done when:**
- [ ] typecheck, lint, test, e2e pass; axe reports no serious issues
- [ ] a before-and-after list for the owner

### Step 25 · Load test, backups and runbook
**Commit:** `chore: load test, backups, runbook`
**Read first:** tech-plan §11, §13.
**You do first:** none.
**Build:**
- A small load script: 15 test members on staging, 10 minutes of normal use. Total under 10,000 requests
  (staging and production share the 100,000/day free limit). Report the slowest endpoints and D1 rows per request.
- A weekly GitHub Action: `wrangler d1 export` of production into a private R2 bucket.
- `docs/runbook.md`: restore D1 with Time Travel, restore from an export, sign everyone out, rotate the VAPID
  keys and `CODE_PEPPER`, what to do on error 1027 (daily limit).
**Done when:**
- [ ] typecheck, lint, test pass; load report written
**You check:** follow the runbook to restore staging to an hour ago and confirm the data went back.

### Gate C · Launch
**Commit:** `chore: v1 launch review`
**Read first:** tech-plan §2 Scope, §12 Security.
**You do first:** none.
**Build:** a table of every scope item and every security item: done or missing, where it lives, the test
that covers it. Don't change code in this step; list the fixes needed and wait.
**Done when:**
- [ ] the table is complete and the owner has decided what to fix before launch
**You check:** fix any gaps with `/step` sessions, then tag `v1.0.0`.
