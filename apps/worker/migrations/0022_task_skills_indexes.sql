DROP INDEX `task_skills_skill_idx`;--> statement-breakpoint
DROP INDEX `task_skills_team_idx`;--> statement-breakpoint
CREATE INDEX `task_skills_skill_team_idx` ON `task_skills` (`skill_id`,`team_id`);--> statement-breakpoint
CREATE INDEX `task_skills_team_task_idx` ON `task_skills` (`team_id`,`task_id`);