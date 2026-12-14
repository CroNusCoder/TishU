CREATE TABLE `goal_projects` (
	`goal_id` text NOT NULL,
	`project_id` text NOT NULL,
	`team_id` text NOT NULL,
	PRIMARY KEY(`goal_id`, `project_id`),
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `goal_projects_team_idx` ON `goal_projects` (`team_id`);--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`title` text NOT NULL,
	`why_md` text DEFAULT '' NOT NULL,
	`quarter` text NOT NULL,
	`owner_member_id` text,
	`progress_mode` text NOT NULL,
	`manual_percent` integer,
	`status` text DEFAULT 'on_track' NOT NULL,
	`archived_at` integer,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `goals_team_quarter_idx` ON `goals` (`team_id`,`quarter`);