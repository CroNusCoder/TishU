# Step 08 plan: devices, revoke, roles and project access

AFK run: written and followed without waiting for approval.

- Pairing: `POST /api/devices/pairing-code` (signed in) makes a 6-digit code, valid 5 minutes, stored as an HMAC, single use.
  `POST /api/pair` on the new device starts its own session. Throttled: 5 failures per IP per 15 minutes, plus a shared
  limit of 50 per 15 minutes, because 6 digits are guessable without one. A `/pair` screen, and a QR linking to it.
- `POST /api/logout/all`: signs out all of a member's own devices.
- `GET /api/team`, `PATCH /api/team/settings` (admin): the two settings from the guide.
- `endInternships()` in `apps/worker/src/cron.ts`, not scheduled until Step 17.
- Team screen from Team.dc.html, except notifications (Week 4).

The guide wants a test for every row of the "Who can" table, but some rows are about routes from Steps 10, 12 and 19. Thin
versions added now, so the rules are enforced and tested on real routes, for those steps to extend:
`POST /api/tasks`, `PATCH /api/tasks/:id` (status only), `POST /api/tasks/:id/comments`, `POST /api/prompts`,
`PATCH /api/prompts/:id`, `POST /api/checkins`.

Where the documents disagree:

- Team.dc.html shows "Mark their tasks done" as a toggle. The tech plan's table says everyone can, always, and the guide
  and schema only have two settings. Following the plan: shown ticked and disabled.
- §6 says Team → Add a device, but Team.dc.html has no such section. Added one, styled like its neighbours.
- The guide's owner check says "revoke yourself". Step 06 blocks revoking the last admin, so this is a separate "Sign out
  all my devices" action, which signs out without disabling the account.
