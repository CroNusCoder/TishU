CREATE TABLE `shipped_reactions` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`review_id` text NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shipped_reactions_review_member_idx` ON `shipped_reactions` (`review_id`,`member_id`);--> statement-breakpoint
ALTER TABLE `teams` ADD `working_days` text DEFAULT '[1,2,3,4,5]' NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `streaks_on` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX `reviews_team_created_idx` ON `reviews` (`team_id`,`created_at`);