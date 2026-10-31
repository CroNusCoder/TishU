# Step 07 plan: join, sessions and the first admin

AFK run: written and followed without waiting for approval. `pnpm admin:bootstrap` is written and unit-tested, never run.

- `apps/worker/src/auth/`:
  - `sessions.ts`: 256-bit token, SHA-256 in the database, cookie or Bearer, 90-day sliding expiry capped at the end date.
    The expiry and `last_seen_at` are rewritten at most hourly, to save D1 writes.
  - `guards.ts`: on every write, `Origin` must match and `POST`/`PUT`/`PATCH` must be JSON.
  - `throttle.ts`: `join_attempts` in D1; 5 failures per IP per 15 minutes, 20 per team per hour.
  - `access.ts`: allowed project ids, looked up only when a route needs them, so a future poll can stay cheap.
- `POST /api/join`, `GET /api/me`, `POST /api/logout`. Auth runs on every `/api` route except `/api/join`, `/api/pair`,
  `/api/clip/*`, `/api/health`.
- `/join` and the welcome screen from Join.dc.html, plus a route guard: signed-out visitors go to `/join`, except Quick
  Send and `/#CODE` links, which stay open.
- `pnpm admin:bootstrap --env <staging|production>`: reads `CODE_PEPPER` from the environment, since a Worker secret
  can't be read back. `pnpm db:seed` prints a one-time local admin code so local sign-in still works.
- Dev sign-in removed.

Differences from the guide:

- The guide requires a test that team A gets 404 on team B's task and project, but those APIs arrive in Steps 09 and 10.
  I'm adding minimal `GET /api/projects/:id` and `GET /api/tasks/:id` so the test exercises real routes.
- Join.dc.html shows "✓ Kovaan team" as you type. That needs an unauthenticated lookup that reveals whether a team code
  exists, so I left it out. Failed joins give one message whichever code was wrong.
- A join never returns the token in its body, so page scripts can't read it. Bearer is accepted now, and the phone app step
  adds a way to obtain one.
