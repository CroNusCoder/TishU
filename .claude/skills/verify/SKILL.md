---
description: Re-check the current TishU step against its Done-when list and commit it if I approve
disable-model-invocation: true
---

Verify the TishU step that is marked `[~]` in `docs/progress.md` (or, if none, the last step marked `[x]`).

1. Run `pnpm typecheck`, `pnpm lint` and `pnpm test`, plus `pnpm e2e` if the step's "Done when" mentions
   Playwright.
2. Go through that step's "Done when" list in `docs/build-guide.md` one item at a time. For each, show the
   evidence (command output, test name, file path, screenshot path) or say clearly that it fails.
3. Check the relevant CLAUDE.md rules against the diff since the last commit (`git diff`): team scoping on
   every query, Zod validation, no secrets in code, tests added.
4. Fix any failure, after telling me what you'll change.
5. Show me the step's "You check" list and ask if those pass. When I say to commit, tick the step `[x]` in
   `docs/progress.md` and commit with the step's message from the guide.
