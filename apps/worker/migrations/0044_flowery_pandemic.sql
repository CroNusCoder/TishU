DROP INDEX `comments_task_idx`;--> statement-breakpoint
CREATE INDEX `comments_task_created_idx` ON `comments` (`task_id`,`created_at`,`team_id`);--> statement-breakpoint
DROP INDEX `tasks_reviewer_status_idx`;--> statement-breakpoint
CREATE INDEX `tasks_team_assignee_status_idx` ON `tasks` (`team_id`,`assignee_id`,`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `tasks_team_status_project_idx` ON `tasks` (`team_id`,`status`,`project_id`,`assignee_id`,`archived_at`,`due_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `tasks_team_status_done_idx` ON `tasks` (`team_id`,`status`,`done_at`);--> statement-breakpoint
CREATE INDEX `tasks_team_due_idx` ON `tasks` (`team_id`,`due_at`);--> statement-breakpoint
CREATE INDEX `tasks_team_prompt_idx` ON `tasks` (`team_id`,`prompt_version_id`);--> statement-breakpoint
CREATE INDEX `tasks_team_reviewer_status_idx` ON `tasks` (`team_id`,`reviewer_id`,`status`);--> statement-breakpoint
DROP INDEX `checklist_items_task_idx`;--> statement-breakpoint
CREATE INDEX `checklist_items_task_idx` ON `checklist_items` (`task_id`,`team_id`,`done`);--> statement-breakpoint
ALTER TABLE `members` ADD `streak_anchor` text;--> statement-breakpoint
ALTER TABLE `members` ADD `late_record` text;--> statement-breakpoint
CREATE INDEX `notifications_member_id_idx` ON `notifications` (`member_id`,`id`);