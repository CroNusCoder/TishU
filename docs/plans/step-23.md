# Step 23 plan: search

AFK run: written and followed without waiting for approval.

- New migration: the FTS5 table `search_index` and a one-off backfill of everything already saved.
- `apps/worker/src/search.ts`: statements that keep it updated, in the same batch as each save or archive of a task, prompt, comment, check-in or file.
- `routes/search.ts`: `GET /api/search?q=`, with prefix matching, ranking, limited to what the member may see, grouped by type. 60 searches a minute per person.
- `/search` from Search.dc.html, with matches highlighted and filters. Search button on Home.

**A conflict for the owner:** Step 25 and tech-plan §13 plan a weekly `wrangler d1 export`, and Cloudflare's docs say export doesn't work on a database with virtual tables, which includes FTS5. The guide asks for FTS5 here, so
this builds it. The index holds nothing that isn't in other tables, so Step 25 can export those tables alone, or drop and rebuild the index around an export. Reported at the top of `docs/afk-report.md`.

Decisions:
- **Two checks on what someone may see.** The search filters by team and project, then every result is loaded from its real table with the team, allowed-project and archived filters. A stale index row can't show anything.
- **`ref_id` is an indexed column,** because finding a row by an unindexed FTS5 column scans the whole table, on every save. Words typed by people only match the `text` column.
- **What's typed is reduced to letters and numbers before reaching FTS5,** then quoted, so no one can write FTS5 query syntax.
- **People comes from the matching tasks,** as nothing about people is indexed: who has the most of them, as in the design's "Working on the most MCQ tasks".
- **Matches are highlighted by splitting the text,** never with raw HTML.
