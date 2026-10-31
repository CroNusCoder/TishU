# Step 03 plan: design tokens and the app shell

AFK run: written and followed without waiting for approval.

- packages/tokens: light and dark colours, radius, spacing, type as plain objects (usable by the phone app later);
  `tokens.css` holds the CSS variables and the Tailwind theme, with a test proving it matches the objects.
- Colour names follow shadcn/ui (`background`, `foreground`, `primary`, `muted-foreground`, ...) plus `link`,
  `danger`, `warn`, `ok` and their soft backgrounds, so shadcn components work unchanged later.
- Inter and JetBrains Mono self-hosted through Fontsource instead of the designs' Google Fonts link, so the strict CSP
  in Step 04 needs no third-party origin.
- Shell: bottom tabs under 768px, sidebar from 768px. `/join` renders outside the shell.
- Theme switch: the Appearance control from `Team.dc.html`, on the Team route. Saved in localStorage, applied before
  first paint by a small external script, which a strict CSP allows.
- The Step 01 health text leaves the page: Home is now an empty route. The e2e test checks `/api/health` through the
  Vite proxy instead.
- Tests: token/CSS sync (Vitest); navigation, theme persistence and the four screenshots (Playwright).
