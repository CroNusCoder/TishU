CREATE TABLE `weekly_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`week_start` text NOT NULL,
	`facts` text NOT NULL,
	`notes_md` text DEFAULT '' NOT NULL,
	`compiled_at` integer NOT NULL,
	`published_at` integer,
	`published_by` text,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `weekly_reviews_team_week_idx` ON `weekly_reviews` (`team_id`,`week_start`);