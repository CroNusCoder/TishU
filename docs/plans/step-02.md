# Step 02 plan: database, schema and seed data

AFK run: no Cloudflare login, so no remote resources. Placeholder IDs in `wrangler.jsonc`.

- Bindings `DB`, `FILES`, `CLIPS` at the top level (local) and under `env.staging` with placeholder IDs.
- `apps/worker/src/db/schema.ts`: every §5 table except `search_index`, with the guide's indexes.
- First migration with drizzle-kit, applied to the local database only.
- `pnpm db:generate`, `pnpm db:migrate`, `pnpm db:seed` (hard-coded `--local`).
- `src/db/seed.ts` builds the seed statements, so a test can run the same data the script loads.
- Tests: migrations apply, all tables and required indexes exist, seed tree matches the guide, uniqueness and
  foreign keys are enforced.

Waiting on the owner: `wrangler login` and creating the staging resources.
