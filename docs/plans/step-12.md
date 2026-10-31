# Step 12 plan: prompts

AFK run: written and followed without waiting for approval.

- `packages/shared/src/prompts.ts`: schemas, `splitPrompt`, `promptVariables`, `fillPrompt`.
- `routes/prompts.ts`: list, detail with all versions, edit, restore, archive, and remembered answers per person.
- Screens: library with search and tag filters; detail with highlighted variables, version history and Restore; Fill in & copy
  with an input per variable, a live preview and "Remember these answers"; a New and Edit prompt form.
- New task's prompt picker works, and "Assign as task" preselects the prompt. Tasks store the `prompt_version_id`, and
  opening the prompt from a task shows that version.
- Tests: variable parsing (repeated, unclosed, nested), versions, restore, answers, other teams; a Playwright flow.

Decisions:
- **Restore copies the old text into a new version** rather than moving a pointer back. History only grows, the next edit can't
  clash on a version number, and tasks keep the exact wording they were given.
- **Variable rules the guide leaves open:** the innermost braces win (`{a{b}}` is `b`); `{` that never closes is plain text; anything
  spanning lines or holding quotes or colons is plain text, so JSON in a prompt isn't mistaken for a blank.
- **Field labels are the variable's name** ("Role {role}"), because variables aren't stored separately (§5), so the design's "How
  many questions?" has nowhere to come from.
- **Saving identical text makes no version,** and neither does changing only the title or tag.
- **Remembered answers don't update `changed_at`:** they're private to one person, and a poll needn't refetch for it.
- **New and Edit prompt have no design,** so the form follows NewTask.dc.html.
- "Used in N tasks" counts only tasks this member could open.
