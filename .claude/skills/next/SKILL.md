---
description: Start the next unfinished TishU build step from docs/build-guide.md
disable-model-invocation: true
---

Run the next TishU build step.

1. Read `docs/progress.md`.
   - If any step is marked `[~]`, it is built but not yet committed. Don't start a new step: show that
     step's "You check" list from `docs/build-guide.md`, ask whether the checks passed, and when I say
     to commit, tick it `[x]`, commit with its message, and stop.
   - Otherwise the current step is the first one marked `[ ]`.
2. Tell me which step it is, in one line.
3. Open that step's section in `docs/build-guide.md` and follow "Every step works the same way" at the
   top of that file, exactly:
   - "You do first": tell me what to do and wait until I confirm.
   - Read everything under "Read first" (and CLAUDE.md rules apply throughout).
   - Present the plan and wait for my approval before editing any file.
   - Build, then run every "Done when" check and fix failures until they pass.
   - Report each "Done when" result with evidence, give me the "You check" list, and mark the step `[~]`.
   - Commit only after I say so, ticking `[x]` in the same commit.
4. If anything in the step is unclear, contradicts `docs/tech-plan.md` or the designs, or needs a
   decision only I can make, ask before building.
5. Add one line under "Notes" in `docs/progress.md` for any decision or deviation worth remembering.
