CREATE TABLE `team_updates` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`month` text NOT NULL,
	`audience` text NOT NULL,
	`body_md` text DEFAULT '' NOT NULL,
	`facts` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_by` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `team_updates_team_month_idx` ON `team_updates` (`team_id`,`month`);