# Step 18 plan: project map

AFK run: written and followed without waiting for approval.

- `lib/map.ts`: pure functions. Rolls people, tasks and the next deadline up through each branch, lays out the tree with dagre, and works out a
  new order after a drag.
- `components/MapCanvas.tsx`: the laptop's wired tree with React Flow. Loaded only on laptops, because phones never use it.
- `components/ProjectMap.tsx`: the side panel (breadcrumb, counts, people with open task counts, task list, "Assign a task here"), the phone's fold-open
  list with connecting lines, and saving a new order.
- `/map` route, with links from Home and the admin sidebar. New task accepts `?project=`, so "Assign a task here" starts in that project.
- Tests: unit tests for the pure functions; Playwright at 1280 and 390, for admin and intern.

Decisions:
- **No new API.** `/api/projects/tree` gives the counts, and `/api/tasks?scope=everyone` gives the rest. That list is cached and shared with the Tasks screen, so opening the map
  often costs no extra reads.
- **People on a project means people with tasks in it,** as in the design's data, not everyone with access.
- **Branch boxes say "5 projects", not the design's "5 labs",** since only one branch in the sample happens to hold labs.
- **Move up and Move down in the side panel, alongside dragging,** so reordering doesn't need a mouse.
- **The design's "Live · 300+ students" and "Target: April" aren't shown,** because nothing stores them. The pill shows the status.
- **React Flow's small attribution link stays.** The library's licence asks for it unless you subscribe, so it isn't mine to remove.
