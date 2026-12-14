-- Step 1.10: every task gets a number per team, shown as <task_prefix>-<number>.
-- Tasks made before this step have none. Number them per team in the order they were made, after any number already
-- given, then move each team's counter past its highest number. The numbering is worked out before any row changes.
UPDATE `tasks` SET `number` = `numbered`.`n`
FROM (
  SELECT `t`.`id` AS `id`,
    `teams`.`task_seq` + ROW_NUMBER() OVER (PARTITION BY `t`.`team_id` ORDER BY `t`.`created_at`, `t`.`id`) AS `n`
  FROM `tasks` AS `t`
  JOIN `teams` ON `teams`.`id` = `t`.`team_id`
  WHERE `t`.`number` IS NULL
) AS `numbered`
WHERE `tasks`.`id` = `numbered`.`id`;--> statement-breakpoint
UPDATE `teams` SET `task_seq` = max(`task_seq`, (SELECT coalesce(max(`number`), 0) FROM `tasks` WHERE `tasks`.`team_id` = `teams`.`id`));--> statement-breakpoint
UPDATE `teams` SET `task_prefix` = 'TSK' WHERE `task_prefix` IS NULL;
