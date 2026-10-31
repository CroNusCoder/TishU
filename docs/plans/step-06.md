# Step 06 plan: members and member codes

AFK run: written and followed without waiting for approval.

- `packages/shared`: Zod schemas for the members API, member and team code format helpers, IST date helpers, a small API
  client that takes `fetch` as an argument (so it stays DOM-free for the phone app) and query keys.
- `apps/worker/src/auth/`: code generation, HMAC-SHA-256 hashing with `CODE_PEPPER`, atomic single-use consumption,
  `requireAdmin`, and a temporary dev sign-in that only works when `ENVIRONMENT=local` (removed in Step 07).
- `apps/worker/src/routes/members.ts`, admin only: list, add, regenerate, revoke, plus the form's options.
  Writes go through one D1 batch so a member can't exist without their code or audit row.
- Any project id from the client is checked against the team. Regenerating removes unused codes. Revoking removes
  sessions, push subscriptions and unused codes. The last active admin can't be revoked, because nothing could recover
  the team from inside the app.
- `.dev.vars` with a random `CODE_PEPPER` is created automatically by `pnpm dev` and `pnpm db:*` if missing.
- `/admin`: the Members page from Admin.dc.html, with its own sidebar items and team code card.
- Tests: code format, only the hash stored, expiry, single use, non-admin 403, audit rows, cross-team ids, the dev
  sign-in refused outside local; a Playwright test of the Add member flow.
