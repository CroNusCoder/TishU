CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`project_id` text,
	`task_id` text,
	`title` text NOT NULL,
	`decision_md` text NOT NULL,
	`why_md` text DEFAULT '' NOT NULL,
	`decided_by` text NOT NULL,
	`decided_on` text NOT NULL,
	`supersedes_id` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supersedes_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `decisions_team_project_idx` ON `decisions` (`team_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `decisions_task_idx` ON `decisions` (`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `decisions_supersedes_idx` ON `decisions` (`supersedes_id`);--> statement-breakpoint
-- Decisions go into search (step 3.04). The table is new and empty, so this fills nothing; it is the copy that a restore's backfill is checked against.
INSERT INTO search_index (kind, ref_id, team_id, project_id, text)
   SELECT 'decision', id, team_id, project_id, title || ' ' || decision_md || ' ' || why_md
   FROM decisions;
