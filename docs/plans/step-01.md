# Step 01 plan: scaffold the monorepo

AFK run: written and followed without waiting for approval.

- Root: pnpm workspace, Turborepo, shared strict tsconfig, ESLint (no `any`, no floating promises), Prettier,
  `.gitattributes` forcing LF, every script listed in CLAUDE.md (`db:*` stubs until Step 02).
- apps/worker: Hono, `GET /api/health`, JSON 404 for unknown `/api/*`, `wrangler.jsonc` serving apps/web's
  build with SPA fallback and `run_worker_first` on `/api/*`. Vitest in the Workers runtime.
- apps/web: React, Vite, Tailwind, shadcn/ui, TanStack Router + Query. One page shows `/api/health`.
  Vite proxies `/api` to the Worker on 8787.
- packages/shared: Zod health schema used by both sides. packages/tokens: skeleton until Step 03.
  Neither includes DOM types, so DOM use fails typecheck.
- tests/: real Playwright smoke test rather than a stub, since it is the evidence for "the page shows the result"
  and Step 03 needs Playwright anyway.

Differences from the guide:

- TypeScript 6.0.x, not 7: typescript-eslint requires `<6.1.0`.
- @cloudflare/vitest-plugin instead of @cloudflare/vitest-pool-workers, which was renamed and no longer updates.
  It supports Vitest 5, so Vitest stays on the latest version.
- `pnpm e2e` is real from this step instead of a stub.
