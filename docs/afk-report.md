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
