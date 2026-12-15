CREATE TABLE `data_export_entries` (
	`export_id` text NOT NULL,
	`seq` integer NOT NULL,
	`path` text NOT NULL,
	`offset` integer NOT NULL,
	`crc` integer NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`export_id`, `seq`),
	FOREIGN KEY (`export_id`) REFERENCES `data_exports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `data_export_parts` (
	`export_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text NOT NULL,
	PRIMARY KEY(`export_id`, `part_number`),
	FOREIGN KEY (`export_id`) REFERENCES `data_exports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `data_exports` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`kind` text NOT NULL,
	`member_id` text NOT NULL,
	`status` text NOT NULL,
	`state` text NOT NULL,
	`progress` integer DEFAULT 0 NOT NULL,
	`bytes` integer,
	`upload_id` text,
	`lease_until` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`ready_at` integer,
	`expires_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `data_exports_team_idx` ON `data_exports` (`team_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `data_exports_status_idx` ON `data_exports` (`status`);--> statement-breakpoint
CREATE TABLE `deleted_teams` (
	`id` text PRIMARY KEY NOT NULL,
	`requested_at` integer NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` text NOT NULL,
	`state` text NOT NULL,
	`rows_removed` integer DEFAULT 0 NOT NULL,
	`files_removed` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE `members` ADD `erased_at` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `deletion_requested_at` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `deletion_due_at` integer;--> statement-breakpoint
ALTER TABLE `teams` ADD `deletion_requested_by` text;