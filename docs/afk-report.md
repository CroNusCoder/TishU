# AFK report

## Step log

### Step 01 · Scaffold the monorepo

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

### Step 02 · Database, schema and seed data (`[~]`, COMMIT02)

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
