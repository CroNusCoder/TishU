# Phase 7 — Quick Send rebuilt

**When this phase is finished:** Quick Send is a separate site on its own short domain. Sending from phone
to a public computer needs no typing of secrets, the encryption protects the text from the server as well,
"read once" really is once, files work, and teams can pass each other one-time secrets.

This is a parallel track. It can start any time after step 1.04 and never blocks the other phases.
It shares nothing with the app: its own Worker, domain, storage and tests (fixed decision 6).

Background: the current version is `docs/quick-send-worker.js`. Its known problems, which this phase fixes:
the 6-character code is the only secret and the stored id lets the server recover it quickly; nothing is
rate limited; delete-on-open is not atomic and the store is eventually consistent; a lost response destroys
the clip; the size check runs after the expensive checks; the page promises more privacy than it gives.

---

### Step 7.01 · Quick Send as its own Worker
**Commit:** `chore(quicksend): own worker in the monorepo`
**Read first:** `docs/quick-send-worker.js`; fixed decision 6.
**You do first:** buy a short second domain for Quick Send and add it to Cloudflare.
**Build:**
- `apps/quicksend` in the monorepo: its own `wrangler.jsonc`, storage bindings, staging and production
  environments, and deploy jobs in the existing GitHub Actions workflow.
- Split the single file into a Worker (API) and a small static page with separate script and style files,
  so the Content-Security-Policy can drop `unsafe-inline`.
- Behaviour unchanged in this step. Tests for what exists: save, read, delete, expiry options, bad input.
- If Quick Send was ever moved into the app under the old guide, remove it from the app here.
**Done when:**
- [ ] tests pass; the page works under a CSP with no inline script or style
**You check:** send a clip on the new staging domain.

### Step 7.02 · Limits and guards
**Commit:** `feat(quicksend): rate limits and guards`
**Read first:** step 1.08 (reuse its approach, not its code); current Cloudflare docs for rate limiting.
**You do first:** none.
**Build:**
- Per-IP limits on create, read and delete, with a much lower limit on reads that miss (guessing).
- Reject by `Content-Length` before reading the body; check length before any pattern check.
- A daily global ceiling on creates set safely below the plan's write limit, with a plain "busy, try later"
  page when reached, so one abuser cannot switch the service off until midnight.
- The stored value must have the exact shape of this app's ciphertext; anything else is refused.
**Done when:**
- [ ] tests for each limit and for the order of checks
**You check:** none.

### Step 7.03 · Read once, for real
**Commit:** `feat(quicksend): atomic read-once`
**Read first:** current Cloudflare docs on Durable Objects (storage, alarms, plan limits) and on KV consistency.
**You do first:** none.
**Build:**
- Move clips from KV to Durable Object storage, one object per clip id, so read-and-delete is a single
  atomic operation and deletes are immediate everywhere. An alarm removes the clip at expiry.
- Two-step burn: the first read hands over the data and marks the clip "delivered, pending confirm"; the
  page confirms after it has decrypted, and the clip is destroyed. An unconfirmed clip is destroyed anyway
  after 2 minutes. During that window the same browser session may fetch again; nobody else can.
- The sender's page can show "opened" or "not opened yet" for the clip it just made.
**Done when:**
- [ ] tests: two simultaneous reads, only one succeeds; a read whose response is lost can be retried by the
      same session within the window; delete is immediate; expiry by alarm
**You check:** open the same link in two browsers at once.

### Step 7.04 · Receive-first with a QR code
**Commit:** `feat(quicksend): qr receive flow`
**Read first:** steps 7.01–7.03; the WebCrypto API documentation.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- The default flow starts on the receiving computer: opening the site creates a random 128-bit key and a
  session id in the browser and shows a QR code. The QR holds the site URL with the session id and the key
  in the fragment, which browsers do not send to servers.
- The phone scans it, lands on the send page, pastes text, and the page encrypts with that key and uploads
  to the session. The computer is waiting on the session and shows the text when it arrives.
- The key is never typed, never stored and never sent to the server. This is the only flow the page may
  describe as end-to-end encrypted.
- Fallback for a phone that cannot scan: a typed code of 10 characters from the same unambiguous alphabet,
  with the stored id and the key each derived through a slow key-derivation step with different labels.
  The page says plainly that this path is weaker.
- A session expires after 10 minutes without a sender and accepts one delivery.
**Done when:**
- [ ] tests: the server never receives the key (asserted on every request the page makes); one delivery per
      session; expiry; the fallback derives id and key separately
- [ ] a Playwright test with two pages acting as computer and phone
**You check:** on a real public-style computer and your phone, send text without typing anything but the site name.

### Step 7.05 · Public-computer hygiene
**Commit:** `feat(quicksend): public computer hygiene`
**Read first:** step 7.04.
**You do first:** none.
**Build:**
- Received text clears itself after 2 minutes without interaction, with a visible countdown and "Keep 2 more minutes".
- After Copy: a clear note that the text is now in this computer's clipboard, and a "Clear clipboard" button
  that overwrites it where the browser allows.
- No code or key ever appears in a URL that enters history: fragments are removed immediately on load, and
  the typed-code flow never uses the URL.
- `autocomplete="off"` on every field; `Cache-Control: no-store` on every response; nothing in localStorage,
  sessionStorage, IndexedDB or a service worker.
- A clear message when the browser is too old for the encryption used, instead of a silent failure.
- Honest wording everywhere on the page about what is and is not protected, and from whom.
**Done when:**
- [ ] tests: storage APIs untouched after a full send and receive; history contains no secrets; auto-clear fires
**You check:** after receiving, use the browser's Back button, history and "reopen closed tab"; nothing comes back.

### Step 7.06 · Files and images
**Commit:** `feat(quicksend): files`
**Read first:** steps 7.03, 7.04; current Cloudflare limits for request size and R2.
**You do first:** none.
**Build:**
- Send one or more files up to a total size set from the plan's limits (start at 25 MB), encrypted in the
  browser in chunks with the session key, stored in R2 under the clip, and removed with it.
- The receiving page decrypts and offers a download; images can be previewed from memory. File names are
  encrypted too.
- Uploads go in chunks with progress and can resume a failed chunk. Per-IP daily volume limits.
- Storage is cleaned by expiry even if a transfer is abandoned halfway.
**Done when:**
- [ ] tests: round trip of a large file is byte-identical; the server stores only ciphertext and never sees
      a file name; abandoned uploads are cleaned up
**You check:** send a photo and a PDF from your phone to a laptop.

### Step 7.07 · One-time secrets for teams
**Commit:** `feat: one-time secrets`
**Read first:** steps 7.03, 7.04; steps 1.17 and 1.07 in the app.
**You do first:** none. No design file: follow the no-design rule.
**Build:**
- In the app, "Send a secret" to a teammate: for a password or an API key. The app opens Quick Send in a new
  tab with the recipient's name shown; the secret is typed and encrypted there, on Quick Send's origin, and
  never passes through the app or its database.
- Quick Send returns a one-time link. The sender chooses how the key travels: shown as a QR to scan in
  person, or copied as a full link to send by another channel. The app notifies the recipient that a secret
  is waiting and stores only who sent to whom and when, never the link's key.
- The secret can be opened once, expires in at most 24 hours, and the sender sees when it was opened.
- The wording says honestly what this protects: no copy left in chat history, one reader, an expiry.
**Done when:**
- [ ] tests: no request to the app's origin ever contains the secret or the key; one open only; the app
      records the event without content
**You check:** send yourself a test secret between two accounts.

### Step 7.08 · The front door
**Commit:** `feat(quicksend): front door`
**Read first:** step 1.18; step 7.05.
**You do first:** approve the wording. No design file: follow the no-design rule.
**Build:**
- Quick Send keeps its own simple look, with one quiet line and link: "From the team behind TishU".
- The app's sidebar and landing page link out to Quick Send.
- A short "How it works" page on Quick Send explaining the QR flow and the encryption in plain words, with
  what the server can and cannot see.
- A way to report abuse, and a daily job that counts creates, reads and misses, so abuse shows up in the
  app's monitoring (step 5.08) without any link between the two systems' data.
**Done when:**
- [ ] the pages exist; no script, cookie or request crosses between the two sites
**You check:** read the "How it works" page as if you had never seen the product.
