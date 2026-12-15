CREATE TABLE `task_question_guides` (
	`team_id` text NOT NULL,
	`question_id` text NOT NULL,
	`guide_id` text NOT NULL,
	PRIMARY KEY(`question_id`, `guide_id`),
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`question_id`) REFERENCES `task_questions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`guide_id`) REFERENCES `guides`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_question_guides_guide_idx` ON `task_question_guides` (`guide_id`);--> statement-breakpoint
CREATE TABLE `task_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`team_id` text NOT NULL,
	`task_id` text NOT NULL,
	`member_id` text NOT NULL,
	`question` text NOT NULL,
	`answer` text,
	`answered_from` text NOT NULL,
	`quote` text,
	`guide_id` text,
	`at` integer NOT NULL,
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`guide_id`) REFERENCES `guides`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `task_questions_task_idx` ON `task_questions` (`task_id`,`at`);