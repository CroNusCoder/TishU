# Additions to the build guide (12 December 2026)

Ideas from `tishu-ideas.md` that were not in the guide, checked for feasibility. All five are feasible on the free tier with no new services. Each one extends an existing step, so step numbers in `docs/progress.md` don't change: add a sub-step line under the step named.

Ideas that stay dropped: Telegram reminders (owner's decision: TishU sends its own notifications), one Claude account shared by the team (breaks identity and Anthropic's terms), team and member codes and invite-link login (replaced by Google sign-in).

---

## 1.03a · Near-black primary buttons

**Extends:** 1.03 Design tokens and the app shell.

- Add a `button.primary` token pair to `packages/tokens`: near-black (not pure #000) with white text in light mode, near-white with near-black text in dark mode. Keep the brand colour for links, focus rings and status only.
- Contrast must pass WCAG AA (4.5:1) in both modes; the focus ring must stay visible on the near-black button.

**Done when:** every primary button uses the token, no hex literal is added outside `packages/tokens`, and Playwright screenshots at 390 px and 1280 px, light and dark, are saved in `tmp/`.

---

## 7.03a · Expiry countdown

**Extends:** 7.03 Read once, for real.

- The sender and the receiver both see a live countdown to expiry (for example "Expires in 4:52").
- The countdown runs from the server's expiry time, not the device clock, so a wrong phone clock can't show a false time.
- At zero the page clears the content from the screen and memory and shows "Expired".

**Done when:** a unit test covers clock skew of ±10 minutes, and an e2e test shows the content cleared at expiry.

---

## 7.05a · Blur until Reveal

**Extends:** 7.05 Public-computer hygiene.

- On the receiving page, the content arrives blurred, with a Reveal button. Nothing is shown in clear text until the person taps it, so a shoulder-surfer or screen recorder sees nothing on load.
- Reveal is held per view; Hide blurs it again. Copy works without revealing.
- Default on for text; the sender can turn it off for a send.
- Blur is CSS on top of text that is already decrypted in the browser, so say plainly on the "How it works" page that it protects against glances, not against someone with access to the device.

**Done when:** e2e tests cover load (blurred), Reveal, Hide, and Copy while blurred; screenshots saved in `tmp/`.

---

## 7.07a · Optional PIN

**Extends:** 7.07 One-time secrets for teams (and available on public sends).

- The sender can add a 4 to 8 digit PIN. The PIN is mixed into the encryption key in the browser (PBKDF2 or Argon2id via WebCrypto or a small WASM library, checked against current docs at the start of the step), so the server never sees the PIN or a hash it could test offline.
- The server allows 5 wrong attempts per send, then deletes the send. Attempts are counted with a Durable Object or D1 row, never with KV writes (Fixed decision 9).
- The PIN is shared out of band (said aloud or messaged separately). The UI says so.
- A wrong PIN never reveals whether the send exists beyond what the code already reveals.

**Done when:** tests cover correct PIN, wrong PIN, lock-out after 5 tries, and that no PIN or PIN hash appears in any request body or log.

---

## 7.08a · Recent sends list (sender's device only)

**Extends:** 7.08 The front door.

- On the device that sent them, show the last 10 sends: when, expiry countdown, opened or not, and a Delete now button.
- Store only the send id, expiry and status in `localStorage`. Never store the content or the key.
- Off on the receiving side, and off by default on any device marked "public computer" in 7.05. A Clear history button removes the list.
- Opened or not comes from a status endpoint that returns only that, rate limited like every unauthenticated endpoint.

**Done when:** tests show no content or key in `localStorage`, Delete now removes the send on the server, and Clear history empties the list.

---

## Progress lines to add

Add these under their parent steps in `docs/progress.md`:

- [ ] 1.03a · Near-black primary buttons
- [ ] 7.03a · Expiry countdown
- [ ] 7.05a · Blur until Reveal
- [ ] 7.07a · Optional PIN
- [ ] 7.08a · Recent sends list
