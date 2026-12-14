CREATE TABLE `certificates` (
	`id` text PRIMARY KEY NOT NULL,
	`public_id` text NOT NULL,
	`team_id` text NOT NULL,
	`member_id` text NOT NULL,
	`kind` text NOT NULL,
	`role_title` text NOT NULL,
	`from_day` text NOT NULL,
	`to_day` text NOT NULL,
	`summary_md` text NOT NULL,
	`facts` text NOT NULL,
	`issued_by` text NOT NULL,
	`issued_at` integer NOT NULL,
	`revoked_at` integer,
	`hidden_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`issued_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `certificates_public_idx` ON `certificates` (`public_id`);--> statement-breakpoint
CREATE INDEX `certificates_team_member_idx` ON `certificates` (`team_id`,`member_id`);--> statement-breakpoint
ALTER TABLE `members` ADD `portfolio_handle` text;--> statement-breakpoint
ALTER TABLE `members` ADD `portfolio_on` integer;--> statement-breakpoint
ALTER TABLE `members` ADD `portfolio_indexable` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `members_portfolio_handle_idx` ON `members` (`portfolio_handle`) WHERE "members"."portfolio_handle" IS NOT NULL;