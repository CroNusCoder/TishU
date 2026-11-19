# Phase 1 — Core workspace

**When this phase is finished:** the owner's own team runs its daily work in TishU on the real domain.
People sign in with Google, see their projects, get tasks that explain themselves, submit work for review,
post a daily check-in, and the owner sees the whole company on one map.

Read `docs/build-guide.md` first: how a step works, the rule for screens with no design, and the fixed decisions.

---

### Step 1.01 · Scaffold the monorepo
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
- Pin exact versions in package.json and commit the lockfile, so every later session installs the same code.
**Done when:**
- [ ] `pnpm install && pnpm typecheck && pnpm lint && pnpm test` all pass
- [ ] `pnpm dev` serves a page on localhost that shows the health result
**You check:** open the page in your browser.

### Step 1.02 · Database, schema and seed data
**Commit:** `feat(db): schema, first migration, seed`
**Read first:** tech-plan §5 Data model (use its column names where a table exists there); fixed decisions 2–5.
**You do first:** run `npx wrangler login` inside apps/worker (it opens a browser).
**Build:**
- With wrangler, create D1, R2 and KV for local dev and for a `staging` environment. Bindings: `DB`, `FILES`,
  `CACHE`. Creating resources is fine; do not run remote migrations.
- `apps/worker/src/db/schema.ts` in Drizzle with these tables only. Later tables arrive with their steps.
  - `teams`: id, name, slug (unique), task_prefix (2–4 capitals, from the slug), timezone, settings (JSON),
    task_seq, changed_at, created_at.
  - `users`: id, google_sub (unique, null until first sign-in), email, name, avatar_url, created_at.
  - `members`: id, team_id, user_id (null until first sign-in), email (trimmed, lowercased), name,
    role (owner / admin / lead / member / guest), status (invited / active / revoked / ended), end_date, created_at.
  - `sessions`: id, user_id, current_team_id, token_hash, device_label, last_seen_at, expires_at, created_at.
  - `projects`: id, team_id, parent_id, name, status (live / building / planned), owner_member_id, sort, archived_at.
  - `project_access`: member_id, project_id.
  - `tasks`: id, team_id, number (per-team sequence), project_id, title, description_md, done_example_md,
    status (todo / in_progress / submitted / changes_requested / done), priority, assignee_id, creator_id,
    reviewer_id, due_at, created_at, updated_at, archived_at.
  - `checklist_items`, `comments`, `mentions` as in tech-plan §5.
  - `audit_log`: id, team_id, actor_member_id, source (web / connector / api / cron), action, target_kind,
    target_id, detail (JSON), at.
- Indexes: members (team_id, email) unique; users (google_sub) unique; sessions (token_hash);
  tasks (team_id, number) unique; tasks (assignee_id, due_at); tasks (project_id, status);
  projects (team_id, parent_id).
- Timezone helpers in packages/shared: start and end of "today" and "this week" for an IANA timezone,
  using `Intl` only. Tests cover Asia/Kolkata, UTC and America/New_York across a daylight-saving change.
- First migration, applied to the LOCAL database only.
- `pnpm db:seed` (local only): the Kovaan team (timezone Asia/Kolkata), an owner, the project tree
  KovaanOS → Labs → Coding Lab (live), Electronics Lab (building), Language Lab (building),
  AI & Data Science Lab (planned), Commerce & Finance Lab (planned); plus Contest portal (live) and
  Website & content; one lead, 3 fake interns as members and 5 sample tasks. Fake `@example.com` emails.
**Done when:**
- [ ] a query against the local DB lists the project tree (show the command and output)
- [ ] timezone helper tests pass
- [ ] you listed every place you departed from tech-plan §5 and why
**You check:** read the schema file once; it is the foundation for everything after.

### Step 1.03 · Design tokens and the app shell
**Commit:** `feat(web): tokens and app shell`
**Read first:** docs/design/README.md; Design: `Main.dc.html`, `MainDark.dc.html`, `Desktop.dc.html`, `Admin.dc.html`.
**You do first:** none.
**Build:**
- packages/tokens: colours (light and dark), radius, spacing and type as CSS variables + a Tailwind preset.
  Light values from the designs: background `#FBFBFA`, surface `#FFFFFF`, text `#37352F`, muted `#73726E`,
  border `#EBEBEA`, accent `#2B66C2`, red `#B42318`/`#FBEDEC`, orange `#B54708`/`#FBF0E4`,
  green `#1F7A45`/`#EDF3EC`. Dark values from `MainDark.dc.html`. Font: Inter (+ JetBrains Mono for prompts),
  self-hosted in the app, not loaded from another site.
- apps/web shell. Under 768px: bottom tabs Home, Tasks, Library, Team. At 768px and up: left sidebar with
  Home, Map, Tasks, Check-ins, Library, Team, and Admin for owners and admins.
  The designs show Prompts and Send tabs: Prompts will live inside Library; Send is an outside link to
  Quick Send, added in step 7.08.
- System / Light / Dark switch saved in localStorage; the logo from `docs/design/logo-mark.png`.
- An empty route for each tab plus `/join` and `/admin`.
**Done when:**
- [ ] Playwright screenshots of the shell at 390px and 1280px, light and dark, saved in `tmp/`
- [ ] a written list of where the shell differs from the designs
**You check:** open the four screenshots; resize a real browser; switch to dark mode.

### Step 1.04 · Deploys, domain and logs
**Commit:** `ci: staging and production deploys`
**Read first:** tech-plan §13; current Cloudflare docs for Workers custom domains and Workers logs.
**You do first:** buy the domain and add it to your Cloudflare account. Create the empty GitHub repo and
push the current commits (Claude Code gives the commands).
**Build:**
- Wrangler environments `staging` and `production`, each with its own D1, R2 and KV (create production
  resources now; still no remote migrations from your machine).
- Hostnames: production app on the root domain; staging on `staging.<domain>`; reserve `files.<domain>`
  and `files-staging.<domain>` for step 2.06. Write the exact dashboard clicks for the owner.
- GitHub Actions: on push to `main` → install, typecheck, lint, test, build, apply D1 migrations to staging,
  deploy staging. On a `v*` tag → the same for production.
- Turn on Workers logs. Middleware adds a request id to every response header and every log line.
  Errors return `{ error, requestId }` in plain words. Never log tokens, full emails or user-written text.
- Tell the owner exactly which Cloudflare API token permissions and which GitHub secrets to create.
- Do not deploy anything yourself.
**Done when:**
- [ ] workflow file passes `actionlint` (or a careful review if actionlint isn't available)
- [ ] the owner has the token permissions, secrets list and domain steps
**You check:** add the secrets, push, watch the Action go green, open the staging URL on your domain.

### Step 1.05 · Members, roles and invites
**Commit:** `feat(auth): members, roles and invites`
**Read first:** fixed decisions 1–3; Design: `Admin.dc.html`.
**You do first:** none.
**Build:**
- Owner/admin-only API: add member (name, role, projects, end date, Google email — required), list, edit
  (including email and role), revoke, restore, reset sign-in.
- Emails are trimmed and lowercased, valid, and unique within a team. No codes of any kind.
- Status: `invited` → `active` → `revoked` (by an admin) or `ended` (past end date). Restore returns a
  revoked member to their previous status.
- Role rules: only an owner can create or change owners and admins; a team always has at least one owner;
  nobody can change their own role.
- Reset sign-in unlinks the member from its user and deletes that user's sessions for this team.
  Changing a member's email does the same.
- The laptop Members page from `Admin.dc.html`: table with role and status, Add member panel with an
  email field and role picker, and a ready-to-copy invite message (app link plus "sign in with <email>")
  where the design shows the two codes.
- `audit_log` rows for add, edit email, role change, revoke, restore, reset sign-in.
- A temporary dev-only sign-in as the seeded owner, enabled only when `ENVIRONMENT=local` (removed in 1.06).
**Done when:**
- [ ] tests for: email normalised, duplicate email in a team rejected, status changes, every role rule,
      a member or lead gets 404 on these routes, audit rows written
- [ ] a written list of where the Members page differs from `Admin.dc.html`
**You check:** add a test member locally with your second Google address; it shows as Invited.

### Step 1.06 · Google sign-in, sessions and the first owner
**Commit:** `feat(auth): google sign-in, sessions, middleware`
**Read first:** fixed decisions 1–2, 5; Design: `Join.dc.html`; Google's current OpenID Connect documentation.
**You do first:** in Google Cloud Console (Claude Code tells you each click): create a project; set up the
OAuth consent screen as External with only the `openid`, `email` and `profile` scopes, then publish it (an
app left in Testing only admits listed test users); create an OAuth client of type Web application with
redirect URIs `http://localhost:<dev port>/api/auth/google/callback`, and the same path on the staging and
production domains. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.dev.vars`, then run the
`wrangler secret put` commands you are given for staging and production.
**Build:**
- Redirect flow only, handled by the Worker. Do not load Google's sign-in script; the CSP stays strict.
- `GET /api/auth/google/start`: create `state`, a PKCE verifier and a `nonce`; keep them in one short-lived
  cookie (HttpOnly, Secure, SameSite=Lax, 10 minutes); redirect to Google with `prompt=select_account`.
  An optional `returnTo` is accepted only if it is a same-origin relative path.
- `GET /api/auth/google/callback`: check `state`; exchange the code (with the PKCE verifier) at Google's
  token endpoint; validate the ID token: issuer, audience = our client id, not expired, `nonce` matches,
  `email_verified` is true. Clear the short-lived cookie.
- Find the user by `google_sub`, or create one. Then link every `invited` member row whose email equals
  the verified email (lowercased) to this user and mark it `active`. A member row already linked to a
  different user is never re-linked (an admin uses Reset sign-in).
- A user with no active membership gets no session into any team: show "Not invited", naming the Google
  account used, with "Use a different account". Revoked and ended memberships do not count.
- Never store Google access or refresh tokens.
- Sessions: 256-bit token, only its SHA-256 stored, HttpOnly + Secure + SameSite=Lax cookie, 90-day sliding
  expiry. Also accept `Authorization: Bearer <token>`. `current_team_id` is the user's most recently used
  active team. Keep "verified Google identity → user → session" in one function so the phone app can reuse it.
- Auth middleware on every `/api` route except `/api/auth/*` and `/api/health`: it loads the user, the
  current team and that team's member row (must be active and not past its end date), plus allowed project
  ids, onto the request context.
- `POST /api/auth/signout` deletes the current session.
- On every write: check `Origin` against the app's own origin, require `application/json`.
- Join screen from `Join.dc.html` with one "Continue with Google" button, then the welcome screen.
- `pnpm admin:bootstrap --env <staging|production> --team "<name>" --timezone <IANA> --email <address>`:
  creates the team and an invited owner. Only the owner runs it. It prints nothing secret.
- Remove the dev-only sign-in from step 1.05.
**Done when:**
- [ ] with Google's token endpoint mocked, a test for each: wrong state, wrong nonce, wrong audience,
      expired token, unverified email, uninvited email, revoked member, ended member, first sign-in links
      the member, later sign-in matches by `google_sub`, a linked member is not re-linked to another user,
      unsafe `returnTo` ignored, a user invited to two teams gets both memberships
- [ ] a test proves a member of team A gets 404 on team B's task and project
- [ ] a written list of where the Join screen differs from `Join.dc.html`
**You check:** sign in locally with the invited Google account; sign out and back in; try an account that
is not invited and see "Not invited".

### Step 1.07 · Devices, revoke and the permission table
**Commit:** `feat(auth): devices, revoke, permissions`
**Read first:** fixed decision 3; Design: `Team.dc.html`.
**You do first:** none.
**Build:**
- `can(member, action, resource)` in packages/shared, used by every API route and by the UI to hide what a
  person cannot do. "Own branches" means projects where the member is `owner_member_id`, and everything under them.

  | Action | owner | admin | lead | member | guest |
  |---|---|---|---|---|---|
  | Manage members | yes | yes, except owners and admins | no | no | no |
  | Team settings | yes | yes | no | no | no |
  | See projects | all | all | assigned | assigned | shared ones, read-only |
  | Create, edit, archive projects | yes | yes | under own branches | no | no |
  | Create tasks | yes | yes | in own branches | for self; for others only if the team setting is on | no |
  | Assign and reassign tasks | yes | yes | in own branches | no | no |
  | Edit a task | yes | yes | in own branches | tasks they created; on assigned tasks only status and checklist ticks | no |
  | Review submissions | yes | yes | in own branches | no | no |
  | Write and link guides | yes | yes | in own branches | only if the team setting is on | no |
  | Comment, post check-ins | yes | yes | yes | yes | no |
  | Read the audit log | yes | yes | no | no | no |

- Team settings (owner/admin): members may create tasks for others (default off); members may write guides
  (default off); members may add and edit prompts (default on, used from step 2.04).
- Adding a device is just signing in with Google on it. Each session stores a device label (from the user
  agent) and last-seen time. The Team screen lists the person's own devices with "Sign out" on each and
  "Sign out everywhere else".
- Revoke deletes the member's sessions for this team and blocks sign-in to it until Restore.
- `endInternships()` marks members past their end date as `ended` and signs them out (scheduled in step 2.03;
  until then the auth middleware already refuses them).
- The Team screen from `Team.dc.html`, with the device list where the design shows the pairing code.
- Warn on the Members page when the team has only one owner.
**Done when:**
- [ ] a test for every cell of the permission table, driven from one data table so it cannot drift
- [ ] tests: signing out one device leaves the others; revoke ends every session and blocks a fresh sign-in
- [ ] a written list of where the Team screen differs from `Team.dc.html`
**You check:** sign in on a second browser; sign it out from the first; revoke a test member and confirm
they are signed out and Google sign-in is refused.

### Step 1.08 · Rate limits and request guards
**Commit:** `feat(api): rate limits and request guards`
**Read first:** fixed decision 9; current Cloudflare docs for the Workers rate-limiting binding and for
Durable Objects on the free plan.
**You do first:** none.
**Build:**
- One middleware for every `/api` route: reject bodies over 1 MB from `Content-Length` before parsing
  (routes that need more declare it); require JSON on writes; Zod-validate body and query.
- Rate limits: per session on signed-in routes; per IP on unauthenticated routes (auth start and callback,
  health, and later waitlist, verify, share and public form routes), stricter there. Return 429 with
  `Retry-After` and a plain message.
- Implementation: the Workers rate-limiting binding if the plan offers it; otherwise a small Durable Object
  counter. Do not use KV writes. Report which you chose and why.
- Security headers on every response: a strict Content-Security-Policy (no inline script, no third-party
  origins), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`,
  HSTS on the real domains.
**Done when:**
- [ ] tests: oversize body rejected before parse, limit reached returns 429, limits are separate per
      session and per IP, headers present on API and page responses
- [ ] the web app still runs under the CSP (Playwright smoke test with no console CSP errors)
**You check:** none.

### Step 1.09 · The project tree
**Commit:** `feat: project tree`
**Read first:** tech-plan §10; Design: `MapDesktop.dc.html` (for the data it needs).
**You do first:** none.
**Build:**
- CRUD for projects per the permission table: name, parent, status (live / building / planned), owner
  (a member), sort order, archive. Moving a project cannot create a loop.
- `GET /api/projects/tree`: the tree this member may see, with open, overdue and done task counts per
  branch from one recursive SQL query.
- A plain admin screen to add, rename, move, set the owner of, and archive projects. (The map is step 1.15.)
**Done when:**
- [ ] tests for tree counts, access filtering, loop prevention, and a lead editing only under own branches
**You check:** build the real KovaanOS tree on staging after deploying.

### Gate A · Before anyone is invited
**Commit:** `test: security gate A`
**Read first:** tech-plan §12; steps 1.05–1.08.
**You do first:** none.
**Build:** act as a security reviewer who did not write this code. For each item: point to the code and the
test that cover it, or report it missing. Try to break each one. Write a failing test for every gap, then fix it.
- `state`, PKCE and `nonce` are required and checked; the short-lived cookie is cleared after use.
- The redirect URI is fixed per environment; `returnTo` cannot send anyone off-site.
- ID token checks: issuer, audience, expiry, `email_verified`.
- An uninvited, revoked or ended account never reaches a team.
- A linked member cannot be taken over by another Google account with the same email.
- No Google tokens are stored; secrets exist only in `.dev.vars` and Wrangler secrets.
- Every `/api` route goes through auth, `can()`, Zod, the rate limiter and the team filter. List all routes.
- No dev-only sign-in or code-based sign-in route exists.
- Session cookie flags; session tokens stored only as hashes; sign-out and revoke really delete them.
**Done when:**
- [ ] a table of item → code → test, with no gaps left
**You check:** push to staging and sign in on your phone. Then tag `v0.1.0`, run
`pnpm admin:bootstrap --env production ...` with your Google address, sign in as owner, and add a second owner.

### Step 1.10 · Tasks API
**Commit:** `feat(api): tasks, checklist, comments`
**Read first:** tech-plan §5, §9; fixed decisions 4–5; the permission table in step 1.07.
**You do first:** none.
**Build:**
- Create, read, update and archive tasks; list with filters (mine or everyone, status, project, due before).
- Each task gets the next number from `teams.task_seq` in the same transaction and is shown as
  `<task_prefix>-<number>`, for example `KOV-42`. Tasks can be fetched by that key.
- Fields: title, description (markdown), "what done looks like" (markdown), project, assignee, reviewer
  (defaults to the creator), priority, due date and time.
- Statuses allowed in this step: todo, in_progress, done. (submitted and changes_requested arrive in 1.13.)
- Checklist items; comments with @mentions matched to team members and saved in `mentions`.
- `GET /api/home`: overdue, due today and due this week, in the team's timezone, for the signed-in member.
- Every write updates `teams.changed_at` and writes an `audit_log` row.
**Done when:**
- [ ] tests for permissions (every relevant row of the table), numbering under concurrent creates, day
      boundaries (a task due 23:30 team time belongs to that day, for two different timezones), @mention parsing
**You check:** nothing visible yet; skim the test names.

### Step 1.11 · Task screens
**Commit:** `feat(web): home and task screens`
**Read first:** Design: `Main.dc.html`, `Tasks.dc.html`, `Desktop.dc.html`, `TaskDetail.dc.html`, `NewTask.dc.html`.
**You do first:** none.
**Build:**
- Home for members ("My day"): overdue, due today, due this week; a slot for the check-in card.
- Tasks: To do / In progress / Done tabs; the laptop board; filters for project and person.
- Task detail: key, properties, "what done looks like", checklist with progress bar, comments with an
  @mention picker. Slots, hidden until their steps: Guide (1.12), Submit (1.13), Files (2.06), Prompt (2.04).
- New task: project, assignee chips, date + time in the team timezone with quick picks, priority.
- All markdown goes through one shared sanitising renderer in apps/web/src/components.
- TanStack Query with optimistic updates for ticking items and changing status.
**Done when:**
- [ ] Playwright: owner creates a task → it appears on the member's Home → member ticks an item and
      replies with an @mention
- [ ] a test that a script tag, an `onerror` attribute and a `javascript:` link in markdown do not execute
- [ ] screenshots at 390 and 1280 wide in `tmp/`, compared with the designs
**You check:** do the same flow by hand on your phone against staging.

### Step 1.12 · Guides
**Commit:** `feat: guides`
**Read first:** fixed decision 7; the permission table.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Tables: `guides` (id, team_id, project_id nullable, title, body_md, version, updated_by, updated_at,
  archived_at); `guide_versions` (guide_id, version, body_md, updated_by, at); `task_guides` (task_id, guide_id).
- API: create, edit (each save is a new version), restore a version, archive, list by project, link and
  unlink a guide to a task. A guide with a `project_id` is that project's guide; a team may also have
  guides with no project.
- Resolving the guide for a task: guides linked to the task; if none, the guide of its project; if none,
  the nearest parent project's guide; if none, nothing. One function, tested.
- Library screen: guides grouped by project, search by title, editor with a markdown preview.
- Task detail: the Guide block shows the resolved guide, collapsed by default on phones, with "from <project>"
  when it is inherited. If there is none, the block does not appear.
- New task and task edit: pick guides to link.
- Body limit 100 KB.
**Done when:**
- [ ] tests for the resolving order, versions and restore, permissions, and that a member without access to
      a project cannot read its guide
- [ ] screenshots approved by the owner before real data was wired
**You check:** write one real guide for a real task and read it on your phone.

### Step 1.13 · Submit and review
**Commit:** `feat: submit and review`
**Read first:** the permission table; step 1.10.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- Statuses now include submitted and changes_requested. Allowed moves: todo → in_progress → submitted →
  (done | changes_requested) → in_progress → submitted … ; reviewers can also set done directly.
- Table `submissions`: id, task_id, member_id, note_md, links (JSON array of https URLs, max 10), round,
  created_at; and `reviews`: id, submission_id, reviewer_id, decision (approved / changes_requested),
  note_md, created_at.
- The assignee submits with a note and links. Unticked checklist items show a warning, not a block.
- The reviewer (the task's reviewer, or anyone `can()` allows) approves or requests changes with a note.
  Approving sets done and records `accepted_first_time` when the round is 1.
- Task detail shows the review history in order. A "To review" list on Home for anyone with reviews waiting.
- Links are stored and shown as text links with `rel="noopener noreferrer nofollow"`; the server never fetches them.
**Done when:**
- [ ] tests for every allowed and refused status move, who may review, rounds, `accepted_first_time`
- [ ] Playwright: member submits → reviewer requests changes → member resubmits → reviewer approves
**You check:** run that loop with a real task on staging.

### Step 1.14 · Daily check-ins
**Commit:** `feat: daily check-ins`
**Read first:** tech-plan §5; Design: `CheckIn.dc.html`, `Main.dc.html` (card).
**You do first:** none.
**Build:**
- Table `check_ins`: id, team_id, member_id, day (the team-timezone date), project_id, done_md, blocked_md,
  tomorrow_md, is_blocked, created_at, updated_at. One per person per team day; editable until midnight team time.
- Home card: posted count and anyone blocked. Today's team feed with a row for anyone who has not posted.
- A blocked check-in is flagged for owners, admins and the lead of that branch (they are notified in 1.17).
- A blocked flag clears when the person posts an unblocked check-in or a reviewer marks it resolved.
**Done when:**
- [ ] tests including the day boundary in two timezones and who can see whose check-ins (same project access rules)
**You check:** post a check-in from your phone; mark one blocked.

### Step 1.15 · The map as the home screen
**Commit:** `feat: project map`
**Read first:** tech-plan §10; Design: `MapDesktop.dc.html`, `Map.dc.html`.
**You do first:** none.
**Build:**
- `health(branch)` in packages/shared, the same on server and client:
  - red: an open task overdue by more than 48 hours, or an uncleared blocked check-in from today or yesterday;
  - amber: any overdue task; or open tasks with no task update, comment or check-in for 5 days; or a member
    on the branch whose end date is within 7 days and who still has open tasks;
  - green: open tasks and none of the above; grey: no open tasks.
  - A parent shows the worst health of itself and its children.
- `/api/projects/tree` now also returns, per branch: health with its reason, owner, people, next deadline,
  and a "one person only" flag when exactly one member has tasks or access there.
- Laptop: React Flow + dagre tree; each node shows name, status, health colour, owner, people and next
  deadline; clicking opens the side panel (breadcrumb, why this colour, open/overdue/done counts, people
  with open task counts, today's check-ins, to-review count, task list, "Assign a task here").
- Phone: the fold-open list with connecting lines and the same health dots; an opened project lists its tasks.
- Owners, admins and leads land on the map; members land on "My day" and reach the map from the menu.
- Owners and admins can drag to reorder siblings (saves sort).
**Done when:**
- [ ] tests for every health rule, parent roll-up, and that a member's map contains only their projects
- [ ] screenshots at 1280 and 390 in `tmp/` compared with the designs
**You check:** make a task overdue and a check-in blocked on staging; the right branches change colour.

### Step 1.16 · Cheap live updates
**Commit:** `perf: change polling`
**Read first:** tech-plan §9, §11.
**You do first:** none.
**Build:**
- `GET /api/changes?since=<ms>` reads only `teams.changed_at` and returns `{ changed, now }`.
- The web app polls it every 30 seconds while the tab is visible and invalidates TanStack Query caches only
  when something changed; refetch on window focus too. (Step 3.08 replaces polling.)
- Measure D1 rows read by one poll, by loading Home, and by loading the map.
**Done when:**
- [ ] reported numbers: rows read per poll (target 1), per Home load (under 100), per map load (under 300
      for the seeded tree); fix indexes if not
**You check:** open TishU in two browsers; a change in one shows in the other within 30 seconds.

### Step 1.17 · Notification inbox
**Commit:** `feat: notification inbox`
**Read first:** tech-plan §7; Design: `Notifications.dc.html`, `Main.dc.html` (bell).
**You do first:** none.
**Build:**
- Table `notifications`: id, team_id, member_id, kind, title, body, link, created_at, read_at;
  index (member_id, read_at).
- `notify(memberIds, kind, title, body, link)` writes rows. Call it for: task assigned or reassigned,
  @mention, comment on your task, deadline changed, work submitted (to the reviewer), changes requested or
  approved (to the assignee), blocked check-in (to owners, admins and the branch lead).
- Nobody is notified of their own action. Never notify someone who cannot see the thing.
- `GET /api/notifications` grouped by team day; mark one or all read; unread count.
- Notifications screen with All / Deadlines / Updates filters; bell badge.
**Done when:**
- [ ] a test per event: it reaches the right people and nobody else
**You check:** assign yourself a task from a second account and see the bell.

### Step 1.18 · Landing page and waitlist
**Commit:** `feat: landing page and waitlist`
**Read first:** `docs/build-guide.md` (the promise and the phases).
**You do first:** approve the page copy Claude Code drafts. No design file: follow the no-design rule.
**Build:**
- Signed-out visitors to `/` see a public page: the promise, three screenshots of the real app (map, a task
  with its guide, a review), what is live now and what is coming, and a waitlist form. Signed-in users go
  to their home.
- Only describe features that exist. Label everything else "coming".
- `POST /api/waitlist` (unauthenticated, rate limited, hidden honeypot field): email, team size, optional
  note. Table `waitlist`. An admin-only CSV export through `pnpm waitlist:export --env`.
- A short privacy note beside the form saying what is stored and how to ask for removal.
- Page weight under 300 KB without the screenshots; no third-party scripts or trackers.
**Done when:**
- [ ] tests: valid signup stored once, duplicate email not stored twice, honeypot rejected, rate limit holds
- [ ] Lighthouse performance and accessibility scores reported for the page
**You check:** read the copy aloud once; submit the form with your own email.

### Gate B · The team uses it every day
**Commit:** `fix: first-week feedback`
**Read first:** the owner's feedback list.
**You do first:** tag a release and invite your team. Use TishU for real work for 2–3 days. Then paste a list
of friction points, including anything a new person did not understand without asking you.
**Build:** group the feedback, present fixes smallest first, wait for approval, then fix them.
**Done when:**
- [ ] each feedback item is fixed, deferred with a reason, or rejected with a reason
**You check:** every active member has finished at least one task through submit and review.
