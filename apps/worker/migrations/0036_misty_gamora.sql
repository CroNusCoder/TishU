CREATE TABLE `setup_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `setup_grants_token_idx` ON `setup_grants` (`token_hash`);--> statement-breakpoint
ALTER TABLE `teams` ADD `created_by` text REFERENCES users(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `setup` text;--> statement-breakpoint
CREATE INDEX `teams_created_by_idx` ON `teams` (`created_by`);--> statement-breakpoint
ALTER TABLE `waitlist` ADD `approved_at` integer;