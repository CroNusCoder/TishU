---
description: Run or redo one specific TishU build step by number or gate letter
argument-hint: "[07 | A | B | C]"
disable-model-invocation: true
---

Run TishU build step $ARGUMENTS from `docs/build-guide.md`.

1. Find the section for step $ARGUMENTS ("Step 07 · …" or "Gate A · …"). If it doesn't exist, list the
   valid steps from `docs/progress.md` and stop.
2. Check `docs/progress.md`. If an earlier step is still `[ ]` or `[~]`, warn me which ones and ask whether
   to go ahead anyway. If this step is already `[x]`, ask whether I want to redo it or fix something in it.
3. Follow "Every step works the same way" at the top of `docs/build-guide.md`: "You do first", read,
   plan and wait for approval, build, run every "Done when" check, report with evidence, mark `[~]`,
   commit only when I say so.
