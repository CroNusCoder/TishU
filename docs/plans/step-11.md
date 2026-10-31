# Step 11 plan: task screens

AFK run: written and followed without waiting for approval.

- `components/Home.tsx`: header, three counts, Overdue, Today and Later this week, tick to mark done, New task button. An empty
  slot for the check-in card (Step 19). The sidebar's "Due soon" gets the overdue badge from Desktop.dc.html.
- `components/Tasks.tsx`: phone tabs and cards with Start, Mark done and Reopen; laptop board with the summary line, a title
  filter and Everyone or Just me.
- `components/TaskDetail.tsx`: properties, checklist with progress bar, Files says "Coming soon", comments rendered as text
  with highlighted @mentions, a picker while typing `@`, and Edit and Archive under More options for whoever can edit.
- `components/TaskForm.tsx`: New task and Edit task. Assignee chips, IST date and time with quick picks, priority.
- `GET /api/me` adds `can`, so screens hide what the API would refuse. The API still decides.
- TanStack Query with optimistic updates for ticking items and changing status. Tests: Playwright flow from the guide.

Where this differs from the designs, and why:
- **A Project field on New task.** Every task needs a project, and NewTask.dc.html has nowhere to choose one.
- **Assign to lists only people who can see the chosen project,** and only "Me" for someone who can't assign others.
- **Interactive controls are at least 44px** where the designs have 34–40px, per CLAUDE.md.
- **The bottom tabs are hidden on task screens,** as the designs show no tabs there.
- **Search, map and bell buttons, the Calendar and Templates links, the prompt picker and the notify toggles** arrive with
  Steps 23, 18, 14, 20, 21, 12 and 17, because what they link to doesn't exist yet.
- **Edit task isn't in the guide.** More options had to do something, and the API already allowed it.
