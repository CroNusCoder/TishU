ALTER TABLE `attachments` ADD `submission_id` text REFERENCES submissions(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `teams` ADD `storage_bytes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Files uploaded before this step count towards the total too.
UPDATE `teams` SET `storage_bytes` = (SELECT COALESCE(SUM(`size`), 0) FROM `attachments` WHERE `attachments`.`team_id` = `teams`.`id`);
