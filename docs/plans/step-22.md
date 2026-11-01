# Step 22 plan: attachments

AFK run: written and followed without waiting for approval.

- `routes/files.ts`: `POST /api/tasks/:id/files` streams the request body into R2 at `team/<id>/task/<id>/<file id>`, max 25 MB. `GET /api/files/:id` checks access, then streams. `DELETE`: the uploader or an admin.
- `packages/shared/src/files.ts`: allowed types, the size limit, filename cleaning.
- The Files block on Task detail, and the paperclip in the comment box. `lib/files.ts` sends the upload, as the JSON API client can't.
- This route is exempt from the JSON rule and the 256 KB limit. It keeps the Origin check, and the exemption is one exact path.
- Rate limit: 30 uploads per person per hour, from tech-plan §12.

Security decisions:
- **An allowlist of types, with no HTML, SVG, or anything else that can run in a page.** A browser reports a file's type and could lie, so what stops harm is how it's served: only the stored allowlisted type, `nosniff`, a `sandbox` CSP, and everything except raster images forced to download.
- **The size is checked from `Content-Length` before any of the file is read,** and an upload with no length is refused, because R2 needs one and it keeps the limit honest.
- **The filename arrives URL-encoded in a header,** and is cleaned of folders and control characters. On the way out it's encoded for `Content-Disposition`, so it can't add a header.
- **If saving the row fails, the R2 object is deleted,** so nothing is left stored with no way to reach it.

Other decisions:
- **Anyone who can see a task can attach to it,** like comments. The guide only limits delete.
- **The paperclip attaches to the task, not to a comment.** §5's `attachments` table has a task and no comment.
- **No total storage limit per team.** R2's free 10 GB is far off for 15 people at 25 MB a file, and Step 25 can add a check if needed.
- **Files stay in R2 when a task is archived,** because tasks are archived and not deleted, and could come back.
