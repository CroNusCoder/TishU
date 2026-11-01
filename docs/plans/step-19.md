# Step 19 plan: daily check-ins

AFK run: written and followed without waiting for approval.

- `routes/checkins.ts`: `GET /api/checkins/today`, and the existing post, which already gives one per person per IST day and is editable until midnight IST because the
  server's clock decides the day.
- `/checkin` from CheckIn.dc.html: your update, then the team's feed, with a row for anyone who hasn't posted.
- Home card: posted count and anyone blocked. It takes the slot left in Step 11.
- A blocked check-in already notifies admins (Step 14). Its link now opens this screen.
- Map side panel: today's check-ins for that project and everything under it.
- Tests: the IST day boundary (23:50 and 00:10), editing until midnight, who can read what, a Playwright flow.

Decisions:
- **The count leaves out admins,** as the design's "2 of 3 interns posted" does on a team of four. Admins can post and appear in the feed, and aren't listed as missing.
- **The feed shows check-ins on projects you can see,** following CLAUDE.md's rule. The count is the whole team's, and says nothing about what was written.
- **The design's Reply button isn't built.** The data model has comments on tasks, not on check-ins, and nothing says what a reply should do. Say if you want one.
- **The time shown is when it was first posted,** and edits keep it, as nothing in §5 stores an edit time.
- **An empty check-in can't be posted from the screen.** The API still accepts one, because the existing "Who can" tests post a bare project.
