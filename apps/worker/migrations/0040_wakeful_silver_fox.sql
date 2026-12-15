CREATE TABLE `billing_events` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`event_id` text NOT NULL,
	`type` text NOT NULL,
	`team_id` text,
	`occurred_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`outcome` text NOT NULL,
	`payload` text NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_events_provider_event_idx` ON `billing_events` (`provider`,`event_id`);--> statement-breakpoint
CREATE INDEX `billing_events_team_idx` ON `billing_events` (`team_id`,`occurred_at`);--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_status` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_customer_id` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_subscription_id` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_renews_at` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_cancels_at` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_grace_until` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `billing_event_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `teams_billing_subscription_idx` ON `teams` (`billing_subscription_id`);