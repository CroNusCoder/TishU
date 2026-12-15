CREATE TABLE `email_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`email_hash` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `email_codes_email_idx` ON `email_codes` (`email_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_codes_expires_idx` ON `email_codes` (`expires_at`);--> statement-breakpoint
CREATE TABLE `sign_in_methods` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`provider` text NOT NULL,
	`subject` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sign_in_methods_subject_idx` ON `sign_in_methods` (`provider`,`subject`);--> statement-breakpoint
CREATE INDEX `sign_in_methods_user_idx` ON `sign_in_methods` (`user_id`);--> statement-breakpoint
CREATE INDEX `sign_in_methods_email_idx` ON `sign_in_methods` (`email`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `sign_in_method_id` text REFERENCES sign_in_methods(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `setup_grants` ADD `sign_in_method_id` text REFERENCES sign_in_methods(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `teams` ADD `sign_in_methods` text DEFAULT '["google","microsoft","email"]' NOT NULL;--> statement-breakpoint
-- Every Google account that has signed in becomes its first sign-in method. The user's own ULID doubles as the row's
-- id: one Google account per user, so it is unique.
INSERT INTO `sign_in_methods` (`id`, `user_id`, `provider`, `subject`, `email`, `created_at`, `last_used_at`)
SELECT `id`, `id`, 'google', `google_sub`, `email`, `created_at`, NULL FROM `users` WHERE `google_sub` IS NOT NULL;
