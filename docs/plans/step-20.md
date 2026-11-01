# Step 20 plan: calendar

AFK run: written and followed without waiting for approval.

- `lib/calendar.ts`: month grid with date-fns (Monday first), and tasks grouped by IST day. Pure functions, so months and midnights can be tested directly.
- `components/Calendar.tsx` at `/tasks/calendar`, from Calendar.dc.html: month with dots coloured overdue, today, later or done; today outlined; tapping a day lists its tasks.
- `GET /api/tasks` gains `dueFrom`, so a month asks only for its own tasks, however many have piled up.
- The Calendar button on Tasks, which waited for this step.

Decisions:
- **A month has as many weeks as it needs,** 4 to 6, rather than always the 42 cells in the design's sample, which happens to be a six-week month.
- **Done tasks stay on the day they were due,** as in the design, not the day they were finished.
- **The calendar shows everyone's tasks you can see,** like the design. Task lists keep their own "Just me" filter.
- A device in another time zone still sees IST days: tested with Los Angeles.
