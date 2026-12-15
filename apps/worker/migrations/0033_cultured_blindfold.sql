CREATE TABLE `ai_pre_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`submission_id` text NOT NULL,
	`answer` text NOT NULL,
	`prompt_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`submission_id`) REFERENCES `submissions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_pre_reviews_submission_idx` ON `ai_pre_reviews` (`submission_id`);--> statement-breakpoint
ALTER TABLE `teams` ADD `ai_pre_review_own` integer DEFAULT false NOT NULL;