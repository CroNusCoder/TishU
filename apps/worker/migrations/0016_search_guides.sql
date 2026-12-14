-- Step 2.07: guides join search. Backfills the ones saved before this step; routes/guides.ts keeps them current.
INSERT INTO search_index (kind, ref_id, team_id, project_id, text) SELECT 'guide', id, team_id, project_id, title || ' ' || body_md FROM guides WHERE archived_at IS NULL;
