ALTER TABLE `checkins` ADD `is_blocked` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `checkins` ADD `resolved_by` text;--> statement-breakpoint
ALTER TABLE `checkins` ADD `resolved_at` integer;--> statement-breakpoint
ALTER TABLE `checkins` ADD `updated_at` integer;--> statement-breakpoint
-- Check-ins posted before step 1.14 that said what blocked someone start flagged.
UPDATE `checkins` SET `is_blocked` = true WHERE `blocked` IS NOT NULL AND `blocked` != '';
