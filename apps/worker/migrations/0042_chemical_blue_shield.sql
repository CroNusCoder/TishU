CREATE TABLE `operator_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`operator_email` text NOT NULL,
	`action` text NOT NULL,
	`subject_team_id` text,
	`target` text,
	`detail` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `operator_audit_at_idx` ON `operator_audit` (`at`);--> statement-breakpoint
CREATE INDEX `operator_audit_team_idx` ON `operator_audit` (`subject_team_id`,`at`);--> statement-breakpoint
CREATE TABLE `operator_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `operator_sessions_token_hash_idx` ON `operator_sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `operator_sessions_expires_idx` ON `operator_sessions` (`expires_at`);--> statement-breakpoint
ALTER TABLE `teams` ADD `suspended_at` integer;