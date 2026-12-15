CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`member_id` text,
	`feature` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`estimated_cost` integer DEFAULT 0 NOT NULL,
	`outcome` text NOT NULL,
	`at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ai_usage_team_at_idx` ON `ai_usage` (`team_id`,`at`);--> statement-breakpoint
CREATE INDEX `ai_usage_member_idx` ON `ai_usage` (`member_id`,`feature`,`at`);--> statement-breakpoint
ALTER TABLE `teams` ADD `ai_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `ai_monthly_budget_micros` integer;