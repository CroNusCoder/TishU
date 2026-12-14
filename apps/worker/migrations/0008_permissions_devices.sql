-- Step 1.07: the member role's switches get their new names, members may be allowed to write guides, and pairing
-- codes go (fixed decision 1: adding a device is signing in with Google on it).
ALTER TABLE `teams` RENAME COLUMN `interns_can_edit_prompts` TO `members_can_edit_prompts`;--> statement-breakpoint
ALTER TABLE `teams` RENAME COLUMN `interns_can_assign` TO `members_can_assign`;--> statement-breakpoint
ALTER TABLE `teams` ADD `members_can_write_guides` integer DEFAULT false NOT NULL;--> statement-breakpoint
DROP TABLE `pairing_codes`;
