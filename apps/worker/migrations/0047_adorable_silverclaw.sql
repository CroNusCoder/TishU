CREATE TABLE `applicants` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`opening_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`answers` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`trial_task_id` text,
	`member_id` text,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`opening_id`) REFERENCES `openings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `applicants_opening_email_idx` ON `applicants` (`opening_id`,`email`);--> statement-breakpoint
CREATE INDEX `applicants_team_idx` ON `applicants` (`team_id`,`opening_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `applicants_email_status_idx` ON `applicants` (`email`,`status`);--> statement-breakpoint
CREATE INDEX `applicants_created_idx` ON `applicants` (`created_at`);--> statement-breakpoint
CREATE INDEX `applicants_trial_task_idx` ON `applicants` (`trial_task_id`);--> statement-breakpoint
CREATE TABLE `openings` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`public_id` text NOT NULL,
	`title` text NOT NULL,
	`description_md` text DEFAULT '' NOT NULL,
	`questions` text NOT NULL,
	`trial_template_id` text,
	`project_id` text,
	`open` integer DEFAULT true NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`trial_template_id`) REFERENCES `templates`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `openings_public_idx` ON `openings` (`public_id`);--> statement-breakpoint
CREATE INDEX `openings_team_idx` ON `openings` (`team_id`);--> statement-breakpoint
CREATE TABLE `trial_passes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trial_passes_token_idx` ON `trial_passes` (`token_hash`);--> statement-breakpoint
CREATE INDEX `trial_passes_expires_idx` ON `trial_passes` (`expires_at`);--> statement-breakpoint
CREATE TABLE `trial_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`applicant_id` text NOT NULL,
	`task_id` text NOT NULL,
	`note_md` text DEFAULT '' NOT NULL,
	`links` text NOT NULL,
	`round` integer NOT NULL,
	`created_at` integer NOT NULL,
	`decision` text,
	`review_note_md` text,
	`reviewer_id` text,
	`reviewed_at` integer,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`applicant_id`) REFERENCES `applicants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reviewer_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trial_submissions_applicant_round_idx` ON `trial_submissions` (`applicant_id`,`round`);