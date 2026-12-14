-- Step 1.05: five roles, invites by Google email, Restore, and no more member codes.
-- Roles keep what each person could do: members become leads, interns become members (their end date stays), and each
-- team's earliest admin who isn't revoked becomes its owner.
UPDATE `members` SET `role` = 'lead' WHERE `role` = 'member';--> statement-breakpoint
UPDATE `members` SET `role` = 'member' WHERE `role` = 'intern';--> statement-breakpoint
UPDATE `members` SET `role` = 'owner' WHERE `id` IN (
  SELECT (
    SELECT `m`.`id` FROM `members` `m`
    WHERE `m`.`team_id` = `t`.`id` AND `m`.`role` = 'admin' AND `m`.`status` <> 'revoked'
    ORDER BY `m`.`created_at`, `m`.`id` LIMIT 1
  ) FROM `teams` `t`
);--> statement-breakpoint
DROP TABLE `member_codes`;--> statement-breakpoint
ALTER TABLE `members` ADD `status_before_revoke` text;--> statement-breakpoint
-- Revoked before this step: Restore brings them back as invited, so they sign in again.
UPDATE `members` SET `status_before_revoke` = 'invited' WHERE `status` = 'revoked';--> statement-breakpoint
-- Emails are compared trimmed and lowercased. Where two rows in a team share one, the older row keeps it.
UPDATE `members` SET `email` = lower(trim(`email`)) WHERE `email` IS NOT NULL;--> statement-breakpoint
UPDATE `members` SET `email` = NULL WHERE `email` = '';--> statement-breakpoint
UPDATE `members` SET `email` = NULL WHERE `email` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `members` `older`
  WHERE `older`.`team_id` = `members`.`team_id` AND `older`.`email` = `members`.`email`
    AND (`older`.`created_at` < `members`.`created_at`
      OR (`older`.`created_at` = `members`.`created_at` AND `older`.`id` < `members`.`id`))
);--> statement-breakpoint
CREATE UNIQUE INDEX `members_team_email_idx` ON `members` (`team_id`,`email`) WHERE "members"."email" IS NOT NULL;
