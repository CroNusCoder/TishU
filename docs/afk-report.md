# AFK report

## Summary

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
