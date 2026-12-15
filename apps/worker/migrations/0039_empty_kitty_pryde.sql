ALTER TABLE `teams` ADD `plan` text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE `teams` ADD `plan_until` integer;--> statement-breakpoint
-- Step 5.04: teams that exist before plans keep everything they have: they start on the Team plan with no end.
UPDATE `teams` SET `plan` = 'team';
