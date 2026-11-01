ALTER TABLE `templates` ADD `project_id` text REFERENCES projects(id);--> statement-breakpoint
ALTER TABLE `templates` ADD `next_run_at` integer;--> statement-breakpoint
ALTER TABLE `templates` ADD `created_by` text REFERENCES members(id);--> statement-breakpoint
ALTER TABLE `templates` ADD `archived_at` integer;--> statement-breakpoint
CREATE INDEX `templates_next_run_idx` ON `templates` (`next_run_at`);