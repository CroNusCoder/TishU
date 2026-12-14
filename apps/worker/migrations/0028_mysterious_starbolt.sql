CREATE TABLE `map_snapshots` (
	`team_id` text NOT NULL,
	`day` text NOT NULL,
	`project_id` text NOT NULL,
	`open` integer NOT NULL,
	`overdue` integer NOT NULL,
	`done` integer NOT NULL,
	`health` text NOT NULL,
	`reason` text NOT NULL,
	PRIMARY KEY(`team_id`, `day`, `project_id`),
	FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON UPDATE no action ON DELETE cascade
);
