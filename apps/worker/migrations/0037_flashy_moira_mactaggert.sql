CREATE TABLE `email_log` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text,
	`member_id` text,
	`to_hash` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`provider_id` text,
	`unsub_hash` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `email_log_created_idx` ON `email_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `email_log_team_created_idx` ON `email_log` (`team_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_log_provider_idx` ON `email_log` (`provider_id`);--> statement-breakpoint
CREATE INDEX `email_log_member_kind_idx` ON `email_log` (`member_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `email_log_unsub_idx` ON `email_log` (`unsub_hash`);--> statement-breakpoint
CREATE TABLE `email_suppressions` (
	`to_hash` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `members` ADD `email_summary` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `email_review` integer DEFAULT false NOT NULL;