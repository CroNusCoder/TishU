CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`google_sub` text,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`avatar_url` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_google_sub_idx` ON `users` (`google_sub`);--> statement-breakpoint
ALTER TABLE `audit_log` ADD `source` text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE `audit_log` ADD `target_kind` text;--> statement-breakpoint
ALTER TABLE `audit_log` ADD `target_id` text;--> statement-breakpoint
ALTER TABLE `audit_log` ADD `detail` text;--> statement-breakpoint
ALTER TABLE `members` ADD `user_id` text REFERENCES users(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `members_user_idx` ON `members` (`user_id`);--> statement-breakpoint
ALTER TABLE `projects` ADD `owner_member_id` text REFERENCES members(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `number` integer;--> statement-breakpoint
ALTER TABLE `tasks` ADD `done_example_md` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `reviewer_id` text REFERENCES members(id);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_team_number_idx` ON `tasks` (`team_id`,`number`);--> statement-breakpoint
ALTER TABLE `teams` ADD `slug` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `task_prefix` text;--> statement-breakpoint
ALTER TABLE `teams` ADD `timezone` text DEFAULT 'Asia/Kolkata' NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `settings` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `task_seq` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Existing teams get a slug and task prefix from their name. A name that isn't plain letters, digits and
-- spaces gets "team-" and the end of its id instead; a repeated slug gets the end of its id added.
UPDATE `teams` SET `slug` = replace(replace(lower(replace(trim(`name`), ' ', '-')), '--', '-'), '--', '-');--> statement-breakpoint
UPDATE `teams` SET `slug` = 'team-' || lower(substr(`id`, -8)) WHERE `slug` = '' OR `slug` GLOB '*[^a-z0-9-]*';--> statement-breakpoint
UPDATE `teams` SET `slug` = `slug` || '-' || lower(substr(`id`, -6)) WHERE EXISTS (SELECT 1 FROM `teams` AS `other` WHERE `other`.`slug` = `teams`.`slug` AND `other`.`id` < `teams`.`id`);--> statement-breakpoint
UPDATE `teams` SET `task_prefix` = upper(substr(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(`slug`, '-', ''), '0', ''), '1', ''), '2', ''), '3', ''), '4', ''), '5', ''), '6', ''), '7', ''), '8', ''), '9', ''), 1, 3));--> statement-breakpoint
UPDATE `teams` SET `task_prefix` = 'TSK' WHERE length(`task_prefix`) < 2;--> statement-breakpoint
CREATE UNIQUE INDEX `teams_slug_idx` ON `teams` (`slug`);