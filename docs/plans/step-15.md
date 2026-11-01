# Step 15 plan: make it installable

AFK run: written and followed without waiting for approval.

- `vite-plugin-pwa` with `injectManifest`, because Step 16 needs its own push handlers in the service worker. `src/sw.ts` precaches the
  app shell and serves `index.html` for navigation, except `/api`. It has no route for API calls, so their answers are never stored.
- Manifest: name TishU, `display: standalone`, colours from `packages/tokens`, icons including maskable and Apple touch.
- `scripts/make-icons.mjs` draws the icons from `docs/design/logo-mark.png` with the browser Playwright already has.
- `InstallCard`: an Install button on Android and laptops, Add to Home Screen steps on iPhone Safari, "open in Safari" on other iPhone
  browsers, and nothing once installed. On `/join` and Team.
- Tests: Chrome's installability check, no `/api` in any cache, offline behaviour, CSP kept on the cached page, install offers.

Decisions:
- **Lighthouse removed its PWA category in version 12, so it can't give this result.** `Page.getInstallabilityErrors` is the same check in
  Chrome that Lighthouse used to read, and a test asserts it comes back empty.
- **Icons are upscaled:** the source logo is 256px, so the 512px icons will look a little soft. A larger logo would fix that, by
  replacing the file and rerunning the script.
- **The install card goes first on `/join` on iPhones,** because the Home Screen app keeps its own sign-in (§6).
- **The service worker isn't used in `pnpm dev`,** so development always sees the latest code.
