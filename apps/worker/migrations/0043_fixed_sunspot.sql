CREATE TABLE `monitor_alerts` (
	`name` text PRIMARY KEY NOT NULL,
	`firing` integer DEFAULT false NOT NULL,
	`since` integer NOT NULL,
	`last_sent_at` integer,
	`detail` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `monitor_counts` (
	`name` text NOT NULL,
	`bucket` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`name`, `bucket`)
);
--> statement-breakpoint
CREATE TABLE `status_note` (
	`id` text PRIMARY KEY NOT NULL,
	`message` text NOT NULL,
	`level` text NOT NULL,
	`updated_at` integer NOT NULL
);
