# Step 24 plan: polish and accessibility

AFK run: written and followed without waiting for approval.

- `tests/a11y.spec.ts`: one test per screen, at 390 and 1280, light and dark: axe (fails on serious or critical), a screenshot in `tmp/polish/`, no sideways scroll, and at 390 every control at least 44px tall.
- A 404 page and an error screen, with no technical detail.
- Loading skeletons on every list, holding still for people who've asked for less motion.
- Visible keyboard focus everywhere, including inputs that hide their own outline. A Skip to content link.
- Cards you can tap anywhere: this closes the note from Week 3, that task titles were links shorter than 44px.
- Empty states where any are missing.
- Compare the screenshots with the designs and fix mismatches.
- A before-and-after list for the owner, in `docs/afk-report.md`.

Decisions are recorded in the report as they come up.
