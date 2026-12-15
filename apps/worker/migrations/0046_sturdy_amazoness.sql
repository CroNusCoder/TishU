CREATE TABLE `gallery_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`public_id` text NOT NULL,
	`source_template_id` text,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`summary` text NOT NULL,
	`kind` text NOT NULL,
	`steps` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`submitted_by` text,
	`created_at` integer NOT NULL,
	`reviewed_at` integer,
	`uses` integer DEFAULT 0 NOT NULL,
	`reports` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`submitted_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gallery_templates_public_idx` ON `gallery_templates` (`public_id`);--> statement-breakpoint
CREATE INDEX `gallery_templates_status_idx` ON `gallery_templates` (`status`,`category`);--> statement-breakpoint
CREATE INDEX `gallery_templates_team_idx` ON `gallery_templates` (`team_id`);