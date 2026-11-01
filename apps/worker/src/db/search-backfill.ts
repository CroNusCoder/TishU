// Fills `search_index` from what's already saved. The migration has its own copy of these, because a migration must never change after it
// has run. The local seed uses these, because its rows go straight into the tables.
export const SEARCH_BACKFILL = [
  `INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'task', id, team_id, project_id, title || ' ' || COALESCE(details, '')
   FROM tasks WHERE archived_at IS NULL;`,
  `INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'comment', c.id, c.team_id, t.project_id, c.body
   FROM comments c JOIN tasks t ON t.id = c.task_id WHERE t.archived_at IS NULL;`,
  `INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'file', a.id, a.team_id, t.project_id, a.filename
   FROM attachments a JOIN tasks t ON t.id = a.task_id WHERE t.archived_at IS NULL;`,
  `INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'checkin', id, team_id, project_id,
     COALESCE(done, '') || ' ' || COALESCE(blocked, '') || ' ' || COALESCE(next, '')
   FROM checkins;`,
  `INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'prompt', p.id, p.team_id, NULL, p.title || ' ' || COALESCE(p.tag, '') || ' ' || v.body
   FROM prompts p JOIN prompt_versions v ON v.prompt_id = p.id AND v.version = p.current_version
   WHERE p.archived_at IS NULL;`,
];
