CREATE TABLE `skills` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skills_team_name_idx` ON `skills` (`team_id`,`name_key`);--> statement-breakpoint
CREATE TABLE `task_skills` (
	`team_id` text NOT NULL,
	`task_id` text NOT NULL,
	`skill_id` text NOT NULL,
	PRIMARY KEY(`task_id`, `skill_id`),
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_skills_skill_idx` ON `task_skills` (`skill_id`);--> statement-breakpoint
CREATE INDEX `task_skills_team_idx` ON `task_skills` (`team_id`);