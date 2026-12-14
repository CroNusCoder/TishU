-- Step 1.06: Google sign-in. A session now belongs to a Google account (users) and is open in one team at a time.
-- Every session made before this had no account behind it, so they all end: people sign in again with Google.
DROP TABLE `sessions`;--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`team_id` text NOT NULL,
	`member_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`device_name` text,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sessions_token_hash_idx` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `sessions_member_idx` ON `sessions` (`member_id`);--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
-- The team code went with member codes in step 1.05; nothing reads it now.
DROP INDEX `teams_team_code_unique`;--> statement-breakpoint
ALTER TABLE `teams` DROP COLUMN `team_code`;--> statement-breakpoint
ALTER TABLE `users` ADD `current_team_id` text REFERENCES teams(id) ON DELETE set null;
