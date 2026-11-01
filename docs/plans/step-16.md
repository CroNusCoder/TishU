# Step 16 plan: web push

AFK run: written and followed without waiting for approval.

- One VAPID key pair: the private key in `.dev.vars` only, the public key in `wrangler.jsonc`. Tests make a new pair each run.
- `apps/worker/src/push.ts`: aes128gcm and VAPID JWT with WebCrypto only, the JWT cached per push service, and subscriptions that answer
  404 or 410 deleted. Tested against the RFC 8291 vector.
- `notify()` also pushes inside `waitUntil`, skipping anyone in their quiet hours. Their inbox still gets it.
- `POST` and `DELETE /api/devices`, `GET /api/devices/push`. Sign-out, revoke and end date already remove subscriptions.
- The service worker shows the notification, and tapping opens its link.
- "Allow" on the welcome screen and Team, asked only from a tap. The Team screen shows who has it on.

Decisions:
- **Only real push services are accepted as endpoints.** The Worker fetches whatever address a browser registers, so without this anyone
  signed in could make it send requests anywhere.
- **The public key reaches the web app from `GET /api/devices/push`,** not the build, so one build works everywhere. With no private key set it
  returns `null` and the button stays hidden, so staging keeps working before the owner adds the secret.
- **One key pair for all environments,** as the AFK brief says. It means a leak from one reaches all, and rotating means everyone allows again.
- **Instant alerts during quiet hours aren't pushed later.** They wait in the inbox. Step 17 holds scheduled reminders until morning, per §7.
- **One server key pair per batch,** because each message has its own salt, which saves CPU.
- `VAPID_SUBJECT` is the repo address, as no domain or contact address exists yet. Change it when there's a domain.
- CPU is measured on Node on this machine, with the network stubbed out. Cloudflare can't be measured from here.
