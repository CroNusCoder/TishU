# Step 04 plan: move Quick Send in

AFK run: written and followed without waiting for approval.

- `apps/worker/src/routes/quicksend.ts`: `PUT`, `GET`, `DELETE /api/clip/:id` on `CLIPS` only, with the live id format,
  200,000-character limit, 5 min / 1 h / 24 h expiry, 409 on a taken id, delete-on-open and the live error codes.
  One addition: the raw body is size-checked before parsing, to stay inside the CPU limit.
- `packages/shared`: Zod schemas for the clip API; the 31-letter alphabet and an unbiased code generator.
- `apps/web/src/lib/quicksend.ts`: encryption with the live parameters (`tishu-id:` SHA-256 id, PBKDF2-SHA-256 with
  200,000 iterations and salt `tishu-key-v1`, AES-GCM with the IV in front).
- `/send`: Send, code and Receive views from QuickSend.dc.html; the received text view comes from the live page, since
  the design has none. `/#CODE` on Home redirects to `/send` and opens the clip, keeping live links working.
- CSP and other headers through a `_headers` file: assets are served without running the Worker.
- Tests: API (save, read once, second read 404, bad input, invalid expiry, and more); a fixed vector generated from the
  live algorithm proves the port is compatible; Playwright sends in one browser context and receives in another, and
  checks the CSP against the built app.
