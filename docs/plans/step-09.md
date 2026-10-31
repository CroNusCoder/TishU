# Step 09 plan: the project tree

AFK run: written and followed without waiting for approval.

- Admin only: `POST /api/projects`, `PATCH /api/projects/:id` (name, parent, status, sort),
  `POST /api/projects/:id/archive`. Parents must be in the team, and a move can't create a loop. Archiving a project
  archives everything under it.
- `GET /api/projects/tree`: one recursive SQL query. Open, overdue and done counts roll up through each branch.
- `/admin/projects`: a plain screen to add, rename, move and archive. The map UI is Step 18.

Decision: the guide says "the tree this member may see" and §6 says members see assigned projects. So a member's tree
contains only what they may see, and a project whose parent they can't see becomes a root. Branch names above them stay
hidden. Step 18 can add ancestors as bare labels if the map feels lost without them.
