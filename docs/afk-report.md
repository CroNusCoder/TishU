# AFK report

## AFK run 2 summary

**The run reached Step 24 and stopped there, as you asked. Nothing blocked it.** Everything is committed on `feat/afk-run-2`, local only: nothing was pushed, merged or deployed, and no `--remote` command or
`wrangler secret put` ran. All checks pass on the final code: typecheck, lint, 756 unit tests (633 Worker, 74 shared, 44 web, 5 tokens) and 94 Playwright tests. Nothing has run on real Cloudflare or a real phone since you checked staging.

| Step | State | Commit |
| --- | --- | --- |
| 02 and 05, ticked as you asked | `[x]` | 3bed27b |
| 10 Tasks API | `[x]` | d18adac |
| 11 Task screens | `[x]` | fd43ef0 |
| 12 Prompts | `[x]` | e17e156 |
| 13 Cheap live updates | `[x]` | ea859ed |
| Week 3 review | | 5eafc34 |
| Gate B | `[ ]` skipped: needs your real use | |
| 14 Inbox | `[x]` | 23563a8 |
| 15 Make it installable | `[x]` | cec3e09 |
| 16 Web push | `[~]` needs your secret and a real phone | 9c1fa21 |
| 17 Scheduled reminders | `[x]` | 7ae3426 |
| Week 4 review | | 0686622 |
| 18 Project map | `[x]` | c0dde91 |
| 19 Daily check-ins | `[x]` | 47c9a2a |
| 20 Calendar | `[x]` | f2768c4 |
| 21 Templates | `[x]` | 5ab32d7 |
| Week 5 review | | 9cca7c3 |
| 22 Attachments | `[x]` | bf8cc83 |
| 23 Search | `[x]` | e017b91 |
| 24 Polish and accessibility | `[x]` | c32961a |
| Week 6 review | | f079d0b |

### Three things to look at first

1. **Step 23 conflicts with Step 25's backups.** The guide specifies FTS5 for search, and Step 25 and §13 plan a weekly `wrangler d1 export`, which [Cloudflare's docs](https://developers.cloudflare.com/d1/best-practices/import-export-data/) say doesn't work on a database with virtual tables.
   I built what the guide says. The index can be rebuilt from other tables, so Step 25 can drop and recreate it around an export, or export the real tables alone. Time Travel isn't affected. Decide before Step 25: details are under Step 23 below.
2. **Merging starts the cron on staging.** It's the first merge with Steps 10–24, so the Deploy workflow applies migrations `0001`–`0004` to staging, deploys, and starts a 5-minute cron that sends **real** reminders, summaries and 7 PM nudges to everyone on staging.
3. **I slipped on one rule, and fixed it.** I wrote Step 20's files in the same message as committing Step 19, so that commit included them and wouldn't have typechecked alone. I amended the local commit and checked it by itself. Details are under Step 20. Also, `.claude/settings.json`
   is still your uncommitted edit. It's in no commit.

### Push the branch and open the PR

Your local `main` is 3 commits behind GitHub, so I branched from `origin/main` (c3f14a8), the code you verified on staging. Branching from local `main` would have brought back placeholder IDs. In PowerShell, from the repo folder, as CroNusCoder:

```powershell
git push -u origin feat/afk-run-2
gh pr create -R CroNusCoder/TishU --base main --head feat/afk-run-2 --title "feat: tasks, notifications, map, files, search and polish (Steps 10-24)" --body "Steps 10 to 24, one commit per step. See docs/afk-report.md."
```

Use a merge commit or rebase, not squash, to keep one commit per step. The PR checks run on Linux for the first time on this code. The commits' Playwright tests aren't part of those checks.

### Waiting on you, in order

1. **Push and merge** (above), then watch the Deploy action.
2. **Step 16:** from `apps/worker`, copy the value after `VAPID_PRIVATE_KEY=` in `apps/worker/.dev.vars`, and paste it when asked. Until you do, the app works and Allow stays hidden.
   ```powershell
   pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env staging
   pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env production
   ```
3. **`STAGING_URL`:** if you haven't set this GitHub variable, the smoke test stays skipped.
4. **Gate B:** use it for real for 2–3 days, then send me your friction list.
5. **Gate A's remainder:** production and inviting interns, as you said.
6. **Decide the backup approach** before Step 25.

### Owner checks, in order

On staging, after merging. Browser and API checks ran locally with Playwright. Screenshots are in `tmp/`, with every screen at both sizes and in both themes in `tmp/polish/`.

1. **Task flow on your phone:** an admin creates a task, it appears on the intern's Home, the intern ticks an item and replies with an @mention.
2. **Two browsers:** a change in one shows in the other within 30 seconds.
3. **Install:** from Chrome on Android and Safari on an iPhone. Both should open without browser bars. The 512px icons are upscaled from the 256px logo, so check they look acceptable.
4. **Push (Step 16):** tap Allow on two devices, assign a task to the second, and look for the push on its lock screen. On iPhone it must be the Home Screen app, on iOS 16.4 or later. **Real push has never run:** delivery was tested only up to the browser's edge.
5. **Reminder:** create a task due in 3 hours 10 minutes. A reminder should arrive within 15 minutes. The real cron has only run locally.
6. **Files:** attach a photo and a PDF on your phone. R2 has only run locally.
7. **Search:** confirm the migration's backfill found what was already on staging.
8. **Prompts:** add two real prompts and fill one in.
9. **Map:** build the real tree, and look at the map at your laptop's width. At 1280 the boxes shrink to fit next to the panel, so the text is smallish.
10. **Dark mode:** the primary blue moved slightly (see Step 24).

### Decisions to review

The step entries below have the full list. These are the most likely to need your call:

- **Who can change a task (Step 10):** status and checklist for the assignee, creator or admin; everything else for the creator or admin. So an intern can't move their own deadline.
- **Home holds your own tasks (Step 10), as the guide says.** Main.dc.html's sample shows several people's.
- **New task has a Project field (Step 11)** that NewTask.dc.html lacks, because a task needs one.
- **Nobody gets a daily summary of nothing (Step 17),** though §7 says "Everyone".
- **The deadline toggle defaults on (Step 17),** where NewTask.dc.html shows it off, because §7 says a missed deadline always alerts.
- **The unused-code warning checks every run (Step 17),** not once a day as the guide says, to honour "6 hours before".
- **A weekly template's tasks appear a day before they're due, and need a project (Step 21).**
- **Interns need "Create tasks for others" to use templates (Step 21).**
- **The check-in count leaves out admins, and the design's Reply button isn't built (Step 19).** Nothing in the data model says what a reply is.
- **One VAPID key pair across environments (Step 16), as you asked.** A leak from one reaches all, and `VAPID_SUBJECT` is the repo address until you have a domain.
- **Two tests I changed, both flagged where they happened:** Gate A's ban on the word VAPID in the config (Step 16), and the schema test's list of tables (Step 23).
- **Still open from run 1:** no screen changes someone's projects or end date after they're added.

### How to run it

The machine still has Node 20.17. In Git Bash, `. .tools/env.sh` sets up the portable Node 22. Then `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev`, and in another terminal `pnpm cron` runs the cron once. Local data needs `pnpm db:migrate` first, as there are four new migrations.

## AFK run 1 summary

**The run reached Gate A and stopped there, as you asked. Nothing blocked it.** Nothing was pushed or deployed, and nothing touched
Cloudflare or GitHub. All checks pass: typecheck, lint, 346 unit tests (312 in the Worker), 32 Playwright tests, and actionlint.

| Step | State | Commit |
| --- | --- | --- |
| 01 Scaffold | `[x]` | 3150e3e |
| 02 Database | `[~]` needs your Cloudflare login | 9b3c799 |
| 03 Tokens and shell | `[x]` | 1e2f601 |
| 04 Quick Send | `[x]` | 3b1749f |
| 05 Deploys | `[~]` needs your GitHub and Cloudflare setup | cb7491c |
| 06 Members | `[x]` | 879927a |
| 07 Join and sessions | `[x]` | c0b79fc |
| 08 Devices and roles | `[x]` | fbdffdd |
| 09 Project tree | `[x]` | 5f3abc0 |
| Gate A | `[~]` security review done; domain, bootstrap and interns are yours | 94cf30f |

The security table is in `docs/security-gate-a.md`. The attack tests found 7 kinds of real gap, all now fixed. The most serious: a
stolen device could get back in after "sign out everywhere", and simultaneous requests beat every throttle.

### Four things to look at first

1. **I broke one of your rules once.** My first Step 09 commit went in with a typecheck error, because that command didn't stop on a
   failed check. I amended that local, unpushed commit to fix it, and commits after that only ran if the checks exited cleanly.
2. **I ran something close to your "never" list.** `wrangler deploy --dry-run --env staging` and `--env production`, once each, in
   Step 05. It builds locally and exits without contacting Cloudflare, so nothing reached either environment. I didn't run it again.
3. **A quoting bug tried to run `pnpm admin:bootstrap`, and it did not run.** While writing this report, backticks in my inline script
   were executed by the shell, including `pnpm e2e\` and `pnpm admin:bootstrap\`. A stray backslash in each name made pnpm stop with
   "Command not found" before anything ran. I checked afterwards: no bootstrap temp folder exists, and this machine has no Cloudflare
   login, so it couldn't have reached anything. The only damage was garbled text in this report, now repaired.
4. **Your `.claude/settings.json` edit is still uncommitted.** It lets `git commit` run without asking. It's yours, so I left it out
   of every commit. It's the only uncommitted change. Revert it if you only wanted that for this run.

### How to run it

The machine still has Node 20.17 and no pnpm, so I used a portable Node 22 and pnpm in `.tools/` (gitignored, inside the repo).

Quickest, in Git Bash from the repo folder, using the portable copy:

```bash
. .tools/env.sh
pnpm db:migrate
pnpm db:seed     # prints the one-time local admin code
pnpm dev         # http://localhost:5173
```

Or install it properly, in an administrator PowerShell: `winget install OpenJS.NodeJS.22`, then `corepack enable`. Avoid
`OpenJS.NodeJS.LTS`, which installs Node 26. In a new terminal, run `pnpm install`, then the three commands above. For `pnpm e2e`,
also run `pnpm exec playwright install chromium`. `pnpm install` may mention agent skills awaiting approval from TanStack
packages; I didn't approve them and nothing needs them. `pnpm e2e` re-seeds the local database, so it wipes local data.

At `/join`, use team code `KOVAAN-4821` and the printed admin code.

### Waiting on you, in order

1. **Steps 02 and 05:** follow `docs/deploy-setup.md`: Cloudflare login and resources, API token, GitHub repo and secrets, the
   `CODE_PEPPER` secrets, then push. Save each pepper somewhere safe, because bootstrap needs it and Cloudflare can't show it again.
2. **Check staging:** watch the Action go green, then open the staging URL and try Quick Send. Also confirm the security headers
   appear there, since everything so far ran on the local Workers runtime.
3. **Gate A:** connect your domain to production if you have one. Run
   `CODE_PEPPER=<staging value> pnpm admin:bootstrap --env staging`, then try joining on your phone.
4. **Go live:** tag `v0.1.0`, run `CODE_PEPPER=<production value> pnpm admin:bootstrap --env production`, join as admin, and add
   the interns.

When a check passes, tell Claude to tick that step `[x]`.

### Owner checks, in order

Screenshots are in `tmp/`. I ran the browser checks with Playwright, but a real browser, a real phone and staging are still yours.

1. **Local app:** `pnpm db:seed`, join in a private window with the printed code, and confirm the same code fails a second time.
   The Step 01 health text is gone from the page, because Home took over that spot.
2. **Shell:** open `shell-390-light`, `shell-390-dark`, `shell-1280-light` and `shell-1280-dark`, resize a real browser, and switch
   to dark mode on the Team tab.
3. **Quick Send:** send from a phone-width window, open it in another browser, and confirm a second open fails.
4. **Members:** add a test member at `/admin`, then confirm the database holds a hash and not the code:
   `pnpm --filter @tishu/worker exec wrangler d1 execute DB --local --command "SELECT code_hash FROM member_codes"`.
5. **Devices:** pair a second browser using the code from the first (Team → Add a device), then choose "Sign out all my devices".
   Both should be signed out. You'll then need a new code: `pnpm db:seed` is the quick way locally.
6. **Schema:** read `apps/worker/src/db/schema.ts` once.
7. **Project tree:** build the real KovaanOS tree at `/admin/projects` on staging, after deploying.

### Decisions to review

The step entries below have the full list. These are the ones most likely to need your call:

- **Native Windows, not WSL.** The kit asks for WSL, but it isn't installed and needs admin rights. Everything works here. CI on Linux
  (Step 05) hasn't run yet, so that's the first real test on another platform.
- **TypeScript 6.0.3, not 7:** typescript-eslint doesn't support 7 yet. Everything else is on its latest version.
- **Thin task, prompt and check-in routes exist early.** The "Who can" tests needed real routes, so Steps 10, 12 and 19 should extend
  these, not replace them.
- **"Mark their tasks done" is shown ticked and disabled.** The design has a toggle, but the plan says everyone can, always, and the
  schema has no such setting. Say if you want a real setting.
- **The last admin can't be revoked,** and "Sign out all my devices" replaces the guide's "revoke yourself". If your only admin signs out
  everywhere, `pnpm admin:bootstrap --env ... --reissue` is the way back in.
- **No live "✓ Kovaan team" check on `/join`,** though the design shows one. It would let anyone test team codes without being
  throttled.
- **A member's project tree hides the branches above what they can see,** so an intern on Coding Lab won't see "KovaanOS" or "Labs".
- **Quick Send has no rate limit,** the same as the live Worker. Someone could use up the 1,000 KV writes a day, which would stop Quick
  Send and nothing else.
- **Missing screens, not in the guide:** nothing can change someone's projects or end date after they're added, and an intern past
  their end date can't rejoin with a new code.

## Step log

### Step 01 · Scaffold the monorepo (3150e3e)

- Built: pnpm + Turborepo workspace; Worker with `/api/health`; web page showing the result; shared Zod schema;
  tokens skeleton; ESLint, Prettier, strict TypeScript; Vitest in the Workers runtime; Playwright smoke test.
- Evidence: typecheck, lint, test (2 tests) and e2e (1 test) pass. On `wrangler dev`: `/api/health` 200,
  `/api/nope` JSON 404, `/some/deep/link` returns index.html. Screenshot: `tmp/step01-health.png`.
- Decisions I made:
  - Native Windows instead of WSL. WSL isn't installed and needs admin rights. CI on Linux (Step 05) will catch
    anything Windows-only. `.gitattributes` forces LF.
  - Portable Node 22.23.4 and pnpm 12.16.1 in `.tools/` (gitignored, inside the repo), because the machine has
    Node 20.17, no pnpm, and global installs are off limits. Store, caches and Playwright's browser are there too.
  - TypeScript 6.0.3, not 7.0.2: typescript-eslint requires `<6.1.0`.
  - @cloudflare/vitest-plugin instead of the tech-plan-era @cloudflare/vitest-pool-workers (renamed, no more
    updates). This replaces my earlier Vitest 4 pin: Vitest stays on latest.
  - `pnpm e2e` is real from this step, not a stub.
  - Your uncommitted `.claude/settings.json` edit (allowing `git commit`) is yours: left uncommitted.
- Owner checks: run `pnpm dev`, open http://localhost:5173, expect "API ok: true".
- Waiting on owner: to run anything yourself, install Node 22 (`winget install OpenJS.NodeJS.22`, then
  `corepack enable`, in an admin PowerShell), or in Git Bash run `. .tools/env.sh` for the portable copy.

### Step 02 · Database, schema and seed data (`[~]`, 9b3c799)

- Built: Drizzle schema for every §5 table except `search_index`, first migration (applied locally only), bindings
  `DB`/`FILES`/`CLIPS` locally and for `staging` with placeholder IDs, `pnpm db:generate|migrate|seed`.
- Evidence: 10 tests pass. Local recursive query lists all 9 projects (see Owner checks). Re-seed gives 9 projects,
  5 tasks, 4 members.
- Departures from §5, and why:
  - `team_id` on every table except `cron_runs` and `join_attempts`. §5 only lists it on some, but §2 says every
    table carries a team, and it lets every query filter on the team directly.
  - `teams.settings` is two boolean columns rather than JSON: the API reads them on permission checks.
  - `id` and `created_at` added wherever §5 omits them; `updated_at` on tasks and prompt_answers. Composite primary
    keys on `project_access`, `mentions`, `prompt_answers`, `join_attempts`.
  - `members.status` is `invited | active | revoked`; `quiet_hours` is nullable JSON (null means the 10 PM–7 AM default).
  - `push_subscriptions` splits "web endpoint + keys" into `endpoint`, `p256dh`, `auth`, `expo_token`.
  - Extra indexes beyond the guide's list, for foreign keys used by list queries.
- Decisions I made: Seed status for "Labs" and "Website & content" is `building`, and KovaanOS is `live` (the guide
  doesn't say). Migration filename is drizzle-kit's generated name.
- Owner checks: read `apps/worker/src/db/schema.ts` once.
- Waiting on owner (needs Cloudflare login, not needed until Step 05 deploys). In `apps/worker`:
  `npx wrangler login`, `npx wrangler d1 create tishu-staging`, `npx wrangler r2 bucket create tishu-staging-files`,
  `npx wrangler kv namespace create tishu-staging-clips`. Then paste the D1 and KV IDs over the placeholders under
  `env.staging` in `apps/worker/wrangler.jsonc`.

### Step 03 · Design tokens and the app shell (1e2f601)

- Built: `packages/tokens` (light, dark, radius, spacing, type, plus `tokens.css` as the CSS variables and Tailwind theme);
  bottom tabs under 768px, sidebar from 768px; System/Light/Dark switch saved in localStorage; logo; routes for every
  tab, `/join`, `/admin`.
- Evidence: 15 unit tests and 9 Playwright tests pass. Screenshots: `tmp/shell-390-light.png`, `shell-390-dark.png`,
  `shell-1280-light.png`, `shell-1280-dark.png`.
- Where the shell differs from the designs:
  - Sidebar links and theme buttons are 44px tall (designs: 42px and 40px), because CLAUDE.md requires 44px targets.
  - Sidebar is a fixed 220px (design uses a flex basis that resolves to about that at 1280px).
  - Home has no search, map, bell, counts or check-in card yet, and the sidebar has no overdue badge: Steps 11, 14, 19.
  - `/admin` uses the normal sidebar. Its own items (Project map, Members, Reminders) and team code card come with Step 06.
  - Dark `muted` (`#2C2C2B`) and `secondary-foreground` (`#C4C3BF`) are my values: MainDark.dc.html doesn't include those
    surfaces.
- Decisions I made: fonts self-hosted through Fontsource instead of the designs' Google Fonts link, so the CSP needs no
  third-party origin. Theme switch lives on the Team route, as in Team.dc.html. Step 01's health text left the page; the
  e2e test now checks the API through the proxy.
- Owner checks: open the four screenshots; resize a real browser; switch to dark mode on the Team tab.

### Step 04 · Move Quick Send in (3b1749f)

- Built: `PUT/GET/DELETE /api/clip/:id` on `CLIPS`; `/send` with Send, code and Receive views; the same encryption;
  `/#CODE` links; strict CSP and security headers through `apps/web/public/_headers`.
- Evidence: 41 worker tests (save, read once, second read 404, bad input, invalid expiry, taken id, routing, separation from
  team data), 9 web tests, 16 Playwright tests including send in one browser and receive in another, and a CSP check on
  the built app with no violations and no external requests. A fixed vector made by running the live algorithm proves
  the port is compatible. Screenshot: `tmp/quicksend-390-light.png`.
- Bugs the tests caught, both fixed: large clips overflowed the stack in base64 encoding, and Vite inlined fonts as `data:`
  URLs, which the CSP blocked. I fixed the code and left the policy as strict as it was.
- Decisions I made:
  - The design has no "received text" view, so I used the live page's textarea, Copy and Clear in the design's style.
  - Added a raw body size check before JSON parsing, to protect the CPU limit. Error codes match the live Worker.
  - The live "Encrypted on this phone" copy from the design also shows on laptops. It's the design's copy, so I kept it.
  - `pnpm test` runs packages one at a time: parallel Vitest runs collided on a shared cache folder on Windows.
  - `pnpm e2e` now builds the web app first, since one test runs against the built app.
- Owner checks: send from a phone-width window, open it in another browser, confirm a second open fails.

### Step 05 · Automatic deploys to staging and production (`[~]`, cb7491c)

- Built: `.github/workflows/deploy.yml` (push to `main` → staging, `v*` tag → production), `env.production` with
  placeholder IDs, a Playwright smoke test for staging, `docs/deploy-setup.md`.
- Evidence: actionlint 1.7.12 exits 0. Smoke test passes against the local Worker. Nothing was pushed or deployed.
- Flag for you: to check the bundles, I ran `wrangler deploy --dry-run --env staging` and `--env production` once each. It
  builds locally and exits without contacting Cloudflare, so nothing reached either environment, but it is close to your
  "never" list. I won't run it again.
- Decisions I made:
  - Added the smoke test because tech-plan §13 asks for it, though the guide's Step 05 list omits it. It runs only once
    you set the `STAGING_URL` variable. It costs 1 KV write per push.
  - The local Worker is named `tishu-local`, so a bare `wrangler deploy` can't create a Worker named `tishu`.
  - `pnpm typecheck` and `pnpm lint` now also cover the Playwright files, which they had been skipping.
- Owner checks: after the setup below, watch the Action go green, open the staging URL, try Quick Send there.
- Waiting on owner: everything in `docs/deploy-setup.md`: Cloudflare resources, API token, GitHub repo, secrets, push.

### Step 06 · Members and member codes (879927a)

- Built: admin-only `GET/POST /api/members`, `GET /api/members/options`, `POST /api/members/:id/code`,
  `POST /api/members/:id/revoke`; codes stored only as HMAC-SHA-256 with `CODE_PEPPER`; the Members page with Add member
  panel, both codes and the ready-to-copy message; audit rows; temporary local-only dev sign-in.
- Evidence: 71 worker tests, 19 shared tests, 18 Playwright tests pass. Screenshot: `tmp/admin-1440-codes.png`.
- Decisions I made:
  - The last active admin can't be revoked (409): nothing inside the app could recover the team.
  - Regenerating deletes unused codes, and a revoked member becomes invited again.
  - The project chips offer leaf projects only, matching the 7 in Admin.dc.html rather than "KovaanOS" and "Labs".
  - Design shows "Message to send her". It says "Message to send" here, since the app doesn't know anyone's pronouns.
  - `Internship ends` uses a native date picker rather than free text.
  - Formatting dates with `Intl` for now rather than date-fns-tz: IST has a fixed offset, and it adds no dependency.
    date-fns can come with the calendar (Step 20).
  - `apps/worker/.dev.vars` is generated with a random `CODE_PEPPER` on first `pnpm dev` or `pnpm db:seed`.
  - `pnpm e2e` now re-seeds the local database first, which wipes local data.
- Owner checks: add a test member locally at `/admin`, then confirm the database holds a hash and not the code:
  `pnpm --filter @tishu/worker exec wrangler d1 execute DB --local --command "SELECT code_hash FROM member_codes"`.

### Step 07 · Join, sessions and the first admin (c0b79fc)

- Built: `POST /api/join`, `GET /api/me`, `POST /api/logout`; sessions per §6 (cookie or Bearer, only SHA-256 stored, 90-day
  sliding, capped at end date); auth on every `/api` route except the four public ones; D1 join throttle; Origin and JSON
  checks on writes; `/join` and welcome screens; route guard; `pnpm admin:bootstrap`. Dev sign-in removed.
- Evidence: 168 worker tests (one for each rule, including team A gets 404 on team B's task and project, in
  `test/access.test.ts`), 23 Playwright tests including joining on the built app under the CSP. I never ran
  `pnpm admin:bootstrap`, as you asked. Its logic is unit-tested, including that an admin it creates can really join.
  Screenshots: `tmp/join-390-light.png`, `tmp/welcome-390-light.png`.
- Decisions I made:
  - Added minimal `GET /api/projects/:id` and `GET /api/tasks/:id`, because the guide's test needs them before Steps 09 and 10.
  - Left out the design's live "✓ Kovaan team" check: it would let anyone test team codes without being throttled. A
    failed join gives one message whichever code was wrong.
  - A join never returns the token in its body. Bearer is accepted, and the phone app step needs to add a way to get one.
  - `admin:bootstrap` needs `CODE_PEPPER` in your environment, since a Worker secret can't be read back. Keep each
    environment's value somewhere safe. `--reissue` issues a new admin code if you ever lose every device.
  - `pnpm db:seed` prints a one-time local admin code, since dev sign-in is gone. Also writes it to a gitignored file for
    Playwright. Local seed admin is now `invited` until it joins.
  - Added `tsx` to run the two scripts, and `/api/logout`, which the guide doesn't list but Revoke's sibling needs.
  - Session expiry slides at most once an hour, to save D1 writes.
- Owner checks: run `pnpm db:seed`, join with the printed code in a private window, confirm the same code fails again.

### Step 08 · Devices, revoke, roles and project access (fbdffdd)

- Built: 6-digit pairing codes with QR and `/pair`; `POST /api/logout/all`; `GET /api/team`; admin-only
  `PATCH /api/team/settings`; `endInternships()` (Step 17 schedules it); the Team screen.
- Evidence: 237 worker tests, 28 Playwright tests. `test/who-can.test.ts` has a describe for every row of the "Who can" table.
  Screenshots: `tmp/team-390-admin.png`, `tmp/team-390-pairing.png`.
- Decisions I made:
  - Thin versions of `POST /api/tasks`, `PATCH /api/tasks/:id`, `POST /api/tasks/:id/comments`, `POST /api/prompts`,
    `PATCH /api/prompts/:id` and `POST /api/checkins`, because the table's rows need real routes before Steps 10, 12 and 19.
    Those steps should extend them, not replace them.
  - Team.dc.html's "Mark their tasks done" toggle contradicts the plan (always allowed), and the schema has no such
    setting. Shown ticked and disabled. Tell me if you want it to be a real setting.
  - `Add a device` is on Team per §6, though the design has no such section.
  - "Sign out all my devices" stands in for the guide's "revoke yourself", which Step 06 blocks for the last admin.
    If the only admin does this, they need `pnpm admin:bootstrap --env ... --reissue` to get back in. The confirm message warns
    about needing a new code.
  - Pairing has a shared limit of 50 failures per 15 minutes on top of the per-IP one, since 6 digits are guessable from
    many addresses. An attacker could use it to block pairing for 15 minutes; they can't get in. Join codes are unaffected.
  - `endInternships` marks people `revoked`, so they show as Revoked in Members.
  - A task can't be assigned to someone who can't see its project.
  - Access to a project includes everything under it, but not the branch above it.
- Gaps I noticed that aren't in the guide, for you to decide on: no screen changes someone's projects or end date after
  they've been added, and a revoked intern whose end date passed can't rejoin with a new code.
- Owner checks: pair a second browser using the code from the first; "Sign out all my devices"; both are signed out.

### Step 09 · The project tree (5f3abc0)

- Built: admin-only add, rename, move, change status and sort, and archive; `GET /api/projects/tree` with open, overdue and done
  counts rolled up through each branch from one recursive SQL query; a plain screen at `/admin/projects`.
- Evidence: 273 worker tests including tree counts and access filtering, 31 Playwright tests. Screenshot: `tmp/projects-1280.png`.
- Test fix worth knowing: Playwright's `browser.newContext()` inherits the signed-in state from the config, so my earlier
  "anonymous" Quick Send and join tests had been running signed in. They now start empty, and a new check proves Quick
  Send sends no cookie. Everything still passes, so no product bug was hiding there.
- Decisions I made:
  - A member's tree holds only what they may see. A project whose parent they can't see becomes a root, with the branch name
    above it hidden. Step 18 can add bare ancestor labels if the map needs them.
  - Archiving a project archives everything under it, and tasks stay in the database.
  - Added "Projects" to the admin sidebar for the plain screen.
- Owner checks: build the real KovaanOS tree on staging after deploying.
- Process slip: my first Step 09 commit went in with a typecheck error in `tests/join.spec.ts` (a duplicate key from my test
  fix), because that command didn't stop on failed checks, which broke your rule. I amended that local, unpushed commit
  so it's clean. Commits now run only after the checks exit successfully.


### Gate A · Before interns get codes (`[~]`, 94cf30f)

- Built: `apps/worker/test/gate-a.test.ts`, the table in `docs/security-gate-a.md`, and fixes for what the attack tests found.
- Evidence: 16 attack tests failed before any fix and all pass now, with 346 unit tests and 32 Playwright tests passing in total.
  The local pepper appears in no tracked file or commit, and no secret-like file is tracked.
- Fixes: throttles count attempts atomically; sign-out-all, revoke and end date delete pairing codes; HEAD no longer uses up a clip;
  all `/api` responses are `no-store` and `nosniff`; dead cookies get cleared; a 256 KB body limit; logs leave out query parameters;
  `Strict-Transport-Security` added.
- Not built yet, so Gate C must check them: plain-text comments (Step 11), VAPID key (Step 16), private files (Step 22), and rate limits
  on search and upload (Steps 22 and 23).
- Other files I changed: `CLAUDE.md`, only to keep its Commands list in sync (`pnpm e2e` re-seeds; `pnpm admin:bootstrap`).
- Decisions I made: Step 22 needs its own body limit, because uploads are bigger than 256 KB. A comment in `apps/worker/src/index.ts` says so.
- Owner checks and waiting on owner: see the summary at the top.

## AFK run 2 step log

Branch `feat/afk-run-2`, from `origin/main` at c3f14a8.

### Step 10 · Tasks API (d18adac)

- Built: create, read, update, archive; list filters (`scope`, `status`, `projectId`, `dueBefore`); checklist; comments with
  @mentions saved in `mentions`; `GET /api/home`; `GET /api/projects/:id/people`. Every write updates `teams.changed_at`,
  including check-ins, which didn't before.
- Evidence: 346 worker tests (34 new in `test/tasks.test.ts`) and 36 shared tests pass, including 23:30 IST belonging to that day,
  00:10 IST being tomorrow while still the same UTC date, mention parsing, and cross-team and cross-project checks.
- Decisions I made:
  - "This week" is the 7 IST days after today, because Main.dc.html lists dates past Sunday under "Later this week".
  - Home holds your own tasks, as the guide says. **Main.dc.html's sample shows several people's tasks, so they differ.**
  - Status and checklist: assignee, creator or admin. Title, details, deadline, priority, project, assignee and archive: creator or
    admin. So an intern can't move their own deadline. The plan only says "mark own tasks done", so check this suits you.
  - @mentions only match people who can see the task's project. A unique first name also matches.
- Owner checks: skim the test names in `apps/worker/test/tasks.test.ts`.

### Step 11 · Task screens (fd43ef0)

- Built: Home, Tasks (phone tabs and laptop board), Task detail, New task and Edit task; overdue badge in the sidebar; `can` on `GET /api/me`.
- Evidence: Playwright runs the guide's flow (admin creates, intern sees it on Home, ticks an item, replies with an @mention). Also checks
  that markup in a comment stays text. Screenshots: `tmp/home-390-light.png`, `tasks-390-light.png`, `tasks-390-dark.png`,
  `tasks-1280-light.png`, `taskdetail-390-light.png`, `newtask-390-light.png`, compared with the designs.
- Decisions I made:
  - New task has a Project field, because every task needs one and **NewTask.dc.html has nowhere to choose it**.
  - Assign to lists only people who can see the project. An intern without the setting sees only "Me".
  - Controls are 44px where the designs have 34–40px, per CLAUDE.md. Bottom tabs hide on task screens, as in the designs.
  - Added Edit task under More options (not in the guide).
- Owner checks: on your phone against staging, once pushed: admin creates a task, it appears on the intern's Home, the intern ticks an item
  and replies with an @mention.

### Step 12 · Prompts (e17e156)

- Built: library with search and tag filters; detail with highlighted variables, version history and Restore; Fill in & copy with a live preview
  and remembered answers; New and Edit prompt; New task's prompt picker and "Assign as task". Tasks keep the version they were given.
- Evidence: 363 worker and 55 shared tests pass, including variable parsing (repeated, unclosed, nested) and restore. Playwright covers add, fill,
  copy (read back from the clipboard), edit, restore and assign. Screenshots: `tmp/prompts-390-light.png`, `promptdetail-390-light.png`,
  `promptfill-390-light.png`, compared with the designs.
- Decisions I made:
  - Restore copies the old text into a new version, so history only grows and tasks keep their exact wording.
  - `{a{b}}` means `b`; an unclosed `{` is text; anything with quotes, colons or line breaks is text, so JSON in a prompt isn't a blank.
  - Fill-in labels are the variable's name ("Role {role}"). **The design's "How many questions?" can't be produced**, because variables aren't
    stored separately (§5).
  - New and Edit prompt have no design, so they follow NewTask.dc.html. Added Archive at the bottom of the detail (the plan requires archiving).
- Owner checks: add two real prompts you use with interns and fill one in.

### Step 13 · Cheap live updates (ea859ed)

- Built: `GET /api/changes`, polling every 30 seconds while the tab is visible, refetching only when something changed, plus a refetch on focus.
- Measured D1 rows read, through the real handlers, for 15 people, 10 projects and 150 tasks (`apps/worker/test/rows-read.test.ts`):
  | What | Rows | Target |
  | --- | --- | --- |
  | One poll | **3**, in 1 statement | 1 |
  | Home, intern on one lab | 73 (56 once `/api/me` is cached) | under 100 |
  | Home, admin | 50 | under 100 |
  | Home, member on every lab | 80 | under 100 |
  | `/api/tasks`, everyone, admin | 639 | none set |
  | `/api/projects/tree`, admin | 341 | none set |
- **The poll misses the target of 1.** Reading `changed_at` adds nothing, but the session check reads the session, member and team rows, and
  skipping that would stop revoked devices being signed out. 15 people polling all day is about 130,000 rows against the 5 million limit.
- What the measuring found, all fixed: Home first read 444 rows. Lists counted each task's checklist twice though no list shows it, so only the
  detail does now. SQLite scanned the whole team's projects per recursive row, so recursive queries force their order with `CROSS JOIN`. The tree
  read about 4,600 rows and now reads tasks once before rolling up. New migration `0001` adds an index on `tasks (team_id, project_id)`.
- Evidence: Playwright shows a change in one browser reaching another within 31 seconds, and a quiet poll refetching nothing.
- Decisions I made: the first poll has no `since`, so opening the app doesn't refetch everything. `POST /api/join` now updates `changed_at`.
- Owner checks: open TishU in two browsers; a change in one shows in the other within 30 seconds.

### Week 3 review (5eafc34)

- `pnpm e2e` passes: 39 tests. Reviewed Steps 10–13 against CLAUDE.md and tech-plan §12.
- Found and fixed:
  - **A real bug:** picking an @mention moved the caret one frame later, so a fast typist's next letter landed in the wrong place. Only showed up
    intermittently in Playwright. The caret is now set straight away, and the flow passed 3 more runs in a row.
  - The status control was 36px, under the 44px rule.
  - Checklist updates, prompt versions and remembered answers relied on an id checked just before. They now filter by team as well, as CLAUDE.md asks.
  - Comments, prompts and versions had no ceiling, so one response could grow past the CPU limit. Now 500, 200 and 100.
  - Task and prompt screens had never run under the CSP on the built app. A new test covers them, and nothing was violated.
- For Step 24: task titles on cards are links shorter than 44px, as in the designs.

### Gate B · The team uses it every day (`[ ]`)

Skipped as you asked: it needs 2–3 days of real use and your feedback list. Waiting on you.

### Step 14 · Inbox (23563a8)

- Built: `notify()` for every "Right away" row in §7; `GET /api/notifications` grouped by IST day with filters; unread count; mark one or all read;
  the Notifications screen; the bell and badge on Home.
- Evidence: 401 worker tests pass, 25 of them new: each event reaches the right people, and nobody is notified of their own action. Playwright covers
  bell, inbox, filter, tap through to the task, mark all read. Screenshots: `tmp/notifications-390-light.png`, `tmp/home-390-bell.png`.
- Decisions I made:
  - Someone mentioned on a task they're assigned gets one notification, the mention.
  - **The design's sample "was added · waiting to join" isn't sent,** because §7 lists "Member joined" instead.
  - The blocked check-in alert fires on a new or changed reason, not on every edit of the same check-in.
  - A notification failure is logged and doesn't fail the task or comment, which has already saved.
  - The Deadlines filter holds reminders, missed deadlines, the summary and the nudge. Everything else is Updates.
  - Search and map buttons on Home arrive with Steps 23 and 18.
- Owner checks: none extra. Real alerts arrive with Step 16.

### Step 15 · Make it installable (cec3e09)

- Built: `vite-plugin-pwa` with our own service worker; manifest; icons including maskable and Apple touch; Install button on Android and laptops; Add to
  Home Screen steps on iPhone Safari, first thing on `/join` and also on Team.
- **Installability result, for you:** Chrome's `Page.getInstallabilityErrors` on the built app returned `{"installabilityErrors":[],"errors":[]}`, with the
  manifest at `/manifest.webmanifest`. A test keeps it that way. **This replaces the Lighthouse result the guide asks for,** because Lighthouse
  removed its PWA category in version 12. This is the same Chrome check it read.
- Evidence: 11 browser tests: no `/api` path in any cache, an API call while offline fails rather than answering from a cache, the cached page keeps its CSP,
  and the app shell opens offline. Screenshot: `tmp/join-390-iphone.png`.
- **A bug from Step 11, fixed here:** joining and pairing stored a member record without the new `can` field, so Prompts or New task would crash straight
  after joining until the next refetch. They now fetch the full record, with a test that opens both screens with no reload.
- Decisions I made:
  - **Icons are upscaled from the 256px logo,** so 512px icons look slightly soft. To fix: replace `docs/design/logo-mark.png` with a larger one and run
    `node scripts/make-icons.mjs`.
  - The service worker is off in `pnpm dev`. Other iPhone browsers are told to open Safari.
- Owner checks: on staging, install from Chrome on Android and from Safari on an iPhone. Both should open without browser bars.

### Step 16 · Web push (`[~]`, 9c1fa21)

- Built: aes128gcm and VAPID JWT with WebCrypto only, in `apps/worker/src/push.ts`; JWT cached; subscriptions answering 404 or 410 deleted; `POST` and `DELETE /api/devices`; `notify()`
  pushes inside `waitUntil`, respecting quiet hours; the service worker shows a push and opens its link on a tap; "Allow" on the welcome screen and Team, only ever from a tap.
- Evidence: 446 worker tests pass, including **the RFC 8291 test vector byte for byte** and a separately written decrypt. Playwright drives the service worker's own `push` and
  `notificationclick` handlers, and proves nothing asks for permission on load. The private key appears in no tracked file or diff (scanned).
- **Measured CPU** (`apps/worker/scripts/measure-push.ts`, 500 runs on Node on this machine, network stubbed):
  | Sending | CPU | Limit |
  | --- | --- | --- |
  | 1 push, JWT cached | 0.50 ms | 10 ms |
  | 1 push, new JWT | 0.56 ms | 10 ms |
  | 15 pushes, JWT cached | 4.69 ms | 10 ms |
  | 15 pushes, new JWT | 5.62 ms | 10 ms |
  This is Node, not Cloudflare, so treat it as an estimate. It also leaves out the request's other work, so 15 pushes is near half the budget. Sends stop at 45 per request, under the 50-subrequest limit.
- Found by testing, fixed: if the browser refused `focus()`, tapping a notification didn't open its link.
- **A test I changed:** Gate A's "wrangler.jsonc holds no pepper or VAPID key" banned the word VAPID, but you asked for the public key in the config. It now bans the private key's
  name and any 43-character key value, and checks the public key's shape.
- Decisions I made:
  - **Endpoints must be real push services** (Google, Mozilla, Apple, Microsoft). The Worker fetches whatever a browser registers, so otherwise anyone signed in could point it anywhere.
  - **One key pair across environments, as you asked.** A leak from one reaches all, and rotating makes everyone tap Allow again.
  - The public key reaches the web app from `GET /api/devices/push`. With no private key set it returns `null` and Allow stays hidden, so staging keeps working until you add the secret.
  - Instant alerts in quiet hours wait in the inbox and aren't pushed later. Step 17 holds scheduled reminders until morning.
  - `VAPID_SUBJECT` is the repo address, because there's no domain or contact address yet. Apple may want a real one: change it in `wrangler.jsonc` once you have a domain.
  - The design's three preference toggles come with Step 17, which is what they control.
- **Waiting on you:** in PowerShell, from `apps/worker`. Copy the value after `VAPID_PRIVATE_KEY=` in `apps/worker/.dev.vars`, and paste it when asked:
  ```powershell
  pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env staging
  pnpm exec wrangler secret put VAPID_PRIVATE_KEY --env production
  ```
- Owner checks: on staging, tap Allow on two devices, assign a task to the second, and look for the push on its lock screen. On iPhone it must be the Home Screen app, on iOS 16.4 or later.

### Step 17 · Scheduled reminders (7ae3426)

- Built: saving a task rewrites its `reminders` rows; one 5-minute cron trigger for due reminders, the 9 AM summary (03:30 UTC), the 7 PM nudge (13:30 UTC), `endInternships()` once per IST
  day, and the unused-code warning; run time in `cron_runs`; a warning on the admin dashboard when the last run is over 15 minutes old. Each run alerts at most 15 people, and the next run continues.
- Also built, because the designs need them and they control what this step sends: Team's toggles (daily summary, task done, overdue), quiet hours per person, New task's three notify toggles. New
  migration `0002`.
- Evidence: 492 worker tests pass, new ones in `test/cron.test.ts`, on a fake clock across all three windows, including 9 AM being exactly 03:30 UTC and a 23:30 IST task counting as today. 50 Playwright tests pass.
- **How to trigger the cron locally:** run `pnpm dev`, then in another terminal `pnpm cron`. It calls the `/__scheduled` address that `wrangler dev --test-scheduled` adds, which exists only in local dev.
- Decisions I made:
  - **The deadline toggle defaults on, though NewTask.dc.html shows it off,** because §7 says a missed deadline always alerts.
  - **The unused-code warning checks every run, not once a day as the guide says,** because §7 says "6 hours before it expires", which a daily check could miss by up to a day.
  - **Nobody gets a summary of nothing,** though §7 says "Everyone". It's each person's own tasks, where the design's sample names several people.
  - The summary and nudge can run up to 3 hours late after an outage, and not after that.
  - A reminder is marked sent before it goes out, so a crash loses one rather than repeating it.
  - Quiet hours hold back the push and not the inbox. The held push is dropped if the task got done overnight.
  - The admin warning shows locally until you run `pnpm cron`, because the cron doesn't fire by itself in `pnpm dev`.
- Owner checks: on staging, create a task due in 3 hours 10 minutes. A reminder should arrive within 15 minutes.

### Week 4 review (0686622)

- `pnpm e2e` passes: 52 tests. Reviewed Steps 14–17 against CLAUDE.md and tech-plan §12.
- Found and fixed:
  - **A failure while notifying could return a 500 after the action had saved.** Worst case was a join: the code already used up, no session cookie, and the person locked out. Everything to do with notifying now
    sits behind a try, and a test makes the database refuse everything to prove it.
  - **Reminders could reach someone revoked, or taken off the project since.** They couldn't open the task. Now checked when the reminder fires, and admins still hear about the missed deadline.
  - A held-back push had no error handling, and a failed cron run logged Drizzle's message, which holds query parameters.
- Added browser tests: the dashboard warning clears after the real scheduled handler runs through `--test-scheduled`, and preferences stick.

### Step 18 · Project map (c0dde91)

- Built: laptop wired tree with React Flow and dagre; side panel with breadcrumb, counts, people with open task counts, task list and "Assign a task here"; phone fold-open list with connecting lines; admins drag to
  reorder siblings; interns can't.
- Evidence: unit tests for roll-ups and layout, and Playwright at 1280 and 390 for admin and intern, including a real mouse drag that survives a reload. Screenshots: `tmp/map-1280-light.png`, `map-1280-dark.png`, `map-390-light.png`,
  compared with the designs.
- Found by testing, fixed: dagre stacks siblings bottom to top when laying out left to right, so the saved order came out reversed.
- Decisions I made:
  - **No new API:** it's built from the tree and the task list the Tasks screen already caches.
  - People on a project are those with tasks in it, as in the design's data, not everyone with access.
  - Branch boxes say "5 projects", not the design's "5 labs". **"Live · 300+ students" and "Target: April" aren't shown,** because nothing stores them.
  - Move up and Move down sit beside dragging, so reordering doesn't need a mouse.
  - At 1280 wide the boxes shrink to fit next to the panel, so text is smallish. It's comfortable from about 1500 wide, where the panel gets its full 496px.
  - React Flow's small attribution link stays, because its licence asks for that unless you subscribe.
- Owner checks: build the real tree on staging, and look at the map at your laptop's width.

### Step 19 · Daily check-ins (47c9a2a)

- Built: `GET /api/checkins/today`; `/checkin` with your update and the team's feed, with a row for anyone who hasn't posted; the Home card with the posted count and anyone blocked; check-ins in the map's side panel for that project and everything under it.
- Evidence: 511 worker tests pass, including the IST boundary (23:50 and 00:10 are different days but the same UTC date), editing until midnight, and that one intern can't read another project's check-in. Playwright covers post, edit, the admin's alert, Home and the map. Screenshots: `tmp/checkin-390-light.png`, `tmp/home-390-checkin.png`.
- Decisions I made:
  - **The count leaves out admins,** as the design's "2 of 3 interns posted" does. They can post and appear in the feed, and aren't listed as missing.
  - **The feed shows only projects you can see,** per CLAUDE.md. The count is the whole team's, and says nothing about what was written.
  - **The design's Reply button isn't built.** The data model has comments on tasks, not check-ins, and nothing says what a reply should do. Tell me if you want one.
  - The time shown is the first post. Edits keep it, as §5 has no edit time.
- Owner checks: post a check-in on your phone and watch the card change on another device within 30 seconds.

### Step 20 · Calendar (f2768c4)

- Built: month grid in IST, Monday first, with dots for overdue, today, later and done; today outlined; tapping a day lists its tasks; date-fns and no calendar library; `dueFrom` on `GET /api/tasks`, so a month asks only for its own tasks.
- Evidence: 37 web tests pass, including months that start or end mid-week (July 2026), a month that fits exactly (February 2027), six-week months, leap years, and tasks at 23:30 and 00:10 IST. Playwright also runs a browser set to Los Angeles, which still sees IST days. Screenshot: `tmp/calendar-390-light.png`.
- **Process slip, fixed:** I wrote this step's files in the same message as committing Step 19, so that commit included them and wouldn't have typechecked alone, which breaks your one-clean-commit-per-step rule. I amended the local, unpushed commit (now 47c9a2a), then ran the checks on it by itself. I now commit each step before writing the next.
- Decisions I made: a month has as many weeks as it needs (4 to 6), rather than always the design's 42 cells. Done tasks stay on the day they were due. The calendar shows everyone's tasks you can see.
- Owner checks: none extra.

### Step 21 · Templates (5ab32d7)

- Built: admins create templates (title, steps with day offset, person and prompt, optional weekly repeat); "Use template" with a project and start date creates every task at once with reminders; the cron run creates repeating ones; the three from the design are seeded locally. New migration `0003`.
- Evidence: 542 worker tests pass, including repeat scheduling across weeks, months and a year, the IST weekday (00:30 IST Saturday is still Friday in UTC), and two runs at the same moment making one set. Playwright covers use, create, edit and archive, plus an intern who can look but not create. Screenshot: `tmp/templates-390-light.png`.
- Decisions I made:
  - **A repeat's time is when its tasks are due, and they appear a day before.** A report due Friday 6 PM has to exist before then, or its 3-hour reminder could never fire.
  - **A repeat needs a project,** which the guide's "weekday + time" leaves out. It's chosen in the form.
  - Steps from "Use template" are due at 9 PM, New task's default, because a step has a day and no time.
  - A step's person keeps it only if they can see the project. Otherwise nobody has it yet, and the screen says how many.
  - "Use" follows "Create tasks for others" in the Who can table, so interns need that setting.
  - After an outage, a week's tasks more than a day past due aren't created.
  - One alert per person, however many tasks they got.
  - **The design's "for every intern" isn't a feature.** Its sample lists one step per person, which is how to set that up here too.
- Owner checks: none extra.

### Week 5 review (9cca7c3)

- `pnpm e2e` passes: 61 tests. Reviewed Steps 18–21 against CLAUDE.md and tech-plan §12.
- Found and fixed:
  - **A repeating template's project name reached people who can't see that project.** Now null for them, with a test.
  - **A 50-step template could pass the 10 ms CPU limit in one request** (a task and two reminders per step). The limit is now 25 steps, and a cron run stops when it's done enough and carries on next time.
  - A link to New task with a project you can't choose left the form stuck. It now falls back to your first project.
  - **A full Home screen read 121 rows, over the 100 target,** since it gained the bell and check-in card. D1 counts rows SQLite sorts, so short lists are now sorted in the Worker. The whole screen now reads **98 rows on first load**, in a test.
- Not fixed, for you to judge: reordering on the map saves one request per sibling. If one fails partway, the order is partly changed until the next try. It doesn't lose data.

### Step 22 · Attachments (bf8cc83)

- Built: `POST /api/tasks/:id/files` streams into R2 at `team/<id>/task/<id>/<file id>`, max 25 MB; `GET /api/files/:id` checks access, then streams; delete for the uploader or an admin; the Files block and the paperclip; 30 uploads per person per hour.
- Evidence: 591 worker tests pass, 46 new: blocked across teams and projects, the size limit (exactly 25 MB passes, a byte more is refused and nothing is stored), the type check, filename attacks (path traversal, header injection), the Origin check still applying to uploads, and the rate limit. Playwright covers attach, download, delete and plain error messages. Screenshot: `tmp/taskdetail-390-files.png`.
- Decisions I made:
  - **An allowlist with no HTML, SVG or anything else that can run in a page.** A browser can lie about a file's type, so the protection is how it's served: only the stored allowlisted type, `nosniff`, a `sandbox` CSP, and everything except raster images forced to download.
  - Uploads are exempt from the JSON rule and the 256 KB limit, on exactly one path, and keep the Origin check.
  - **The paperclip attaches to the task, not to a comment,** because `attachments` in §5 has no comment.
  - Anyone who can see a task can attach to it, like comments.
  - **No total storage limit per team.** R2's free 10 GB is far off for this team. Files stay in R2 when a task is archived.
- Owner checks: attach a photo and a PDF on your phone against staging. R2 has only run locally so far.

### Step 23 · Search (e017b91)

- Built: migration `0004` with the FTS5 table `search_index` and a backfill; updated in the same batch as saving or archiving a task, prompt, comment, check-in or file; `GET /api/search?q=` with prefix matching, ranking, limited to what the member may see, grouped by type; `/search` with highlighted matches and filters; Search on Home; 60 searches a minute per person.
- Evidence: 631 worker tests pass, including an intern can't find tasks, comments, files or check-ins from projects they aren't on, nothing crosses teams, losing access takes effect at once, a stale index row shows nothing, and FTS5 syntax typed as a search is only text. Playwright covers it end to end. Screenshot: `tmp/search-390-light.png`.
- **A conflict you need to decide, before Step 25:** the guide specifies FTS5 here, and Step 25 and §13 plan a weekly `wrangler d1 export`. [Cloudflare's docs](https://developers.cloudflare.com/d1/best-practices/import-export-data/) say export doesn't work on a database with virtual tables, FTS5 included. I built what the guide says. The index holds nothing that isn't in other tables, so it can be rebuilt with the statements in `apps/worker/src/db/search-backfill.ts`. Step 25's options: drop the index, export, recreate it (search is briefly empty); or export the real tables through a script that skips `search_index*`. A [Cloudflare docs change](https://github.com/cloudflare/cloudflare-docs/pull/34586) from late October describes a new export option for this, but that dump can't be imported back into D1, and I couldn't confirm it has shipped in Wrangler. D1 Time Travel isn't affected. Nothing is broken until Step 25.
- Decisions I made:
  - Two checks: the search filters by team and project, then every result reloads from its real table with the usual rules.
  - People comes from the matching tasks, as nothing about people is indexed. Searching someone's name won't find them unless it's in the text.
  - A test I changed: the schema test's list of tables with no team now skips FTS5's five internal tables, by exact name.
- Measured in the Week 6 review: a search with 30 matches reads 322 rows.
- Owner checks: search for something on your phone against staging, and confirm the migration's backfill found what was already there.

### Step 24 · Polish and accessibility (c32961a)

- Built: `tests/a11y.spec.ts` runs axe on all 22 screens at 390 and 1280, light and dark; a 404 page and an error screen; loading skeletons; empty states; visible keyboard focus; Skip to content.
- Evidence: **axe reports no serious or critical issues on any screen.** 94 Playwright tests pass. Each screen also fails if it scrolls sideways or, at 390, has a control under 44px. I compared the 88 screenshots in `tmp/polish/` with the designs on contact sheets.
- Before and after, for you:
  | Where | Before | After |
  | --- | --- | --- |
  | Dark mode buttons | White on `#3577D4`: 4.42:1, under the 4.5:1 minimum | `#2F71CD`, **a small change from MainDark.dc.html** |
  | "Planned" pills and branch labels | Grey on grey: 4.25:1 | The palette's darker grey |
  | Selected and unread rows | Grey on blue tint: 4.48:1 | A lighter tint |
  | Task and prompt cards | Only the title was tappable, under 44px | The whole card, with its buttons still their own |
  | Search boxes and date fields | No focus ring: they hid their own | A ring on the box around them |
  | Search screen | No heading | One for screen readers |
  | Unknown address | A blank page | "We can't find that page", with a link Home |
  | A screen failing to load | Nothing useful | "Something went wrong", with Try again |
  | Lists while loading | Empty | Grey skeletons, still for people who ask for less motion |
  | Empty Tasks tabs and board columns | "Nothing to do yet" or blank | A line saying what's next |
  | Prompt previews | A third line poked out under the clamp | Exactly two lines |
  | Keyboard | Tab through everything | Skip to content first |
- Decisions I made: the 44px check counts a checkbox by its label and a stretched link by its card. Screenshots ran on seeded data, so a very long real name is untested on every screen.
- Owner checks: tab through a screen with your keyboard, and look at dark mode on your phone.

### Week 6 review (f079d0b)

- `pnpm e2e` passes: 94 tests. Reviewed Steps 22–24 against CLAUDE.md and tech-plan §12, then checked the whole run: no existing migration changed, neither local secret appears anywhere in the branch's history, no `any`, `packages/*` free of DOM APIs, the lockfile passes a frozen install, and web and shared tests pass in UTC, Los Angeles, Kolkata and Auckland.
- Found and fixed: **push never released its responses.** Workers allows 6 open connections, so a fan-out could have stalled on real Cloudflare, which no local test would show. Each response is now released, with a test. Also added tests for the wording of "how long ago" and for sending through the runtime's own `fetch`.
- Measured: a search with 30 matches reads 322 rows. A whole Home screen reads 98. 15 pushes cost about 5.5 ms of CPU on Node.
- Updated: `docs/security-gate-a.md` now lists what was built since for Gate C to review, and `docs/deploy-setup.md` has the real resource names, the VAPID secret and a note about the cron.
- Left for Gate C and Step 25: a load test, backups, and any total storage limit for files.
