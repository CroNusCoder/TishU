CREATE TABLE `ai_cache` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`feature` text NOT NULL,
	`language` text DEFAULT '' NOT NULL,
	`content_hash` text NOT NULL,
	`answer` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_cache_key_idx` ON `ai_cache` (`team_id`,`feature`,`language`,`content_hash`);--> statement-breakpoint
CREATE INDEX `ai_cache_created_idx` ON `ai_cache` (`created_at`);--> statement-breakpoint
ALTER TABLE `members` ADD `preferred_language` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `ai_languages` text DEFAULT '["en","hi"]' NOT NULL;