# TishU

Team space + Quick Send clipboard for the Kovaan team (5–15 people).
One Cloudflare Worker serves the web app and the API. A phone app (Expo) comes after the web.

## How we work — read this first
- The build order is `docs/build-guide.md`. Progress is tracked in `docs/progress.md`.
- Work only on the step I name, or the one `/next` picks. Never start another step on your own.
- Before writing code for a step: read its "Read first" list, present a plan, and wait for my approval.
- A step is built when every "Done when" item passes. Then mark it `[~]` in `docs/progress.md`.
  Mark it `[x]` only after I say to commit, and include that change in the commit.
- If a step needs something only I can do (logins, secrets, dashboards, testing on my phone),
  stop and tell me exactly what to do and why.
- If the guide, the plan and the designs disagree, or one of them looks wrong, say so. Don't guess.
- Keep this file short. If a rule needs changing, propose the edit to me.

## Product spec
- `docs/tech-plan.md`: stack, data model, sign-in, notifications, limits, security checklist.
- `docs/design/`: every screen as an HTML design source. `docs/design/README.md` maps file → screen.
  Match layout, copy, colours and spacing. Sample names in the designs are fake.
- `docs/quick-send-worker.js`: the live Quick Send code to port in Step 04.

## Stack
- pnpm workspaces + Turborepo
- apps/worker: Hono on Cloudflare Workers; D1 + Drizzle; R2 (files); KV (Quick Send); one cron trigger
- apps/web: React + Vite + TypeScript, TanStack Router + Query, Tailwind + shadcn/ui, vite-plugin-pwa
- packages/shared: Zod schemas, API types and client, query keys, IST date helpers
- packages/tokens: canvas colours, spacing, radius, type (light + dark)
- apps/mobile (Expo) comes later: keep packages/* free of DOM APIs

## Commands (Step 01 creates these; keep this list in sync)
- `pnpm dev`            worker + web locally
- `pnpm test`           Vitest
- `pnpm typecheck`      tsc across the repo
- `pnpm lint`
- `pnpm db:generate`    drizzle-kit migration from schema changes
- `pnpm db:migrate`     apply migrations to the LOCAL D1
- `pnpm db:seed`        local sample data
- `pnpm cron`           run the cron once against `pnpm dev`
- `pnpm e2e`            Playwright (re-seeds the local database first)
- `pnpm admin:bootstrap --env <staging|production>`  first admin; only the owner runs it
- `pnpm backup --env <staging|production|local> --output <file>`  export the database; see docs/runbook.md
- `pnpm restore-backup --database <name> --remote|--local --file <file>`  load an export into an empty database
- `pnpm load-test --url <staging or localhost>`  Step 25's load test; refuses anything else

## Rules
- TypeScript strict. No `any`.
- Validate every request body and query string with Zod schemas from packages/shared.
- Every query filters by the session's team_id and the member's allowed projects. The one exception
  is the project tree, which shows every team member each project's name, status, task counts and people.
  Never trust an id from the client on its own.
- Times: UTC epoch milliseconds in the database, shown in Asia/Kolkata (IST).
- IDs: ULIDs.
- Secrets live only in `.dev.vars` (gitignored) or `wrangler secret put`. Never print them in full.
- Quick Send stays anonymous and end-to-end encrypted. Never link it to team data.
- UI: match docs/design/, use packages/tokens, 44px touch targets, works at 390px wide and in dark mode.
- The Workers free plan allows 10 ms CPU per request: no heavy work in request handlers.
- Add or update tests with every feature. A step is built only when
  `pnpm typecheck && pnpm lint && pnpm test` pass.
- Never deploy, never run migrations with `--remote`, and never touch production unless I ask.
- Conventional commit messages (feat:, fix:, chore:, ci:, perf:), one commit per step.

## Where things live
- API routes: apps/worker/src/routes/
- Auth middleware: apps/worker/src/auth/
- DB schema: apps/worker/src/db/schema.ts; migrations: apps/worker/migrations/
- Cron and push: apps/worker/src/cron.ts, apps/worker/src/push.ts
- Screens: apps/web/src/routes/; shared UI: apps/web/src/components/
