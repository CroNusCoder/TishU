# Step 13 plan: cheap live updates

AFK run: written and followed without waiting for approval.

- `GET /api/changes?since=<ms>` returns `{ changed, now }`. The session check already reads the team's row, so it makes no query of
  its own. `changed` uses `>=`, so a write in the same millisecond as the last poll can't be missed.
- `useChangePolling` in the shell: a TanStack Query that polls every 30 seconds, stops while the tab is hidden, polls on return, and
  invalidates the other queries only when something changed. A revoked session gets a 401, which sends them to /join.
- `test/rows-read.test.ts` runs the real handlers against a D1 binding that adds up `meta.rows_read`.
- `POST /api/join` updates `changed_at`, because the Team and Members screens change.

Decisions:
- **A poll reads 3 rows, not the target's 1.** Reading `changed_at` costs nothing extra, but checking the session reads the session,
  member and team rows in one statement, and every signed-in request needs that. Getting to 1 would mean skipping the session check
  on polls, which would stop revoked devices being signed out.
- The first poll has no `since`, so opening the app doesn't refetch everything straight away.
