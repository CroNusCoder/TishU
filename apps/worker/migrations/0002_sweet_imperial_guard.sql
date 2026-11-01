ALTER TABLE `member_codes` ADD `warned_at` integer;--> statement-breakpoint
ALTER TABLE `members` ADD `notify_summary` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `notify_done` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `notify_overdue` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `remind_before` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `remind_at_deadline` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX `notifications_member_kind_idx` ON `notifications` (`member_id`,`kind`,`created_at`);