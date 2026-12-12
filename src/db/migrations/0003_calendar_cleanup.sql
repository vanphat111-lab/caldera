CREATE TABLE `calendar_cleanups` (
	`end_user_id` text PRIMARY KEY NOT NULL,
	`phase` text NOT NULL,
	`requested_at` integer NOT NULL,
	`completed_at` integer,
	`next_attempt_at` integer,
	`failure` text,
	`credentials` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`end_user_id`) REFERENCES `end_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_cleanups_next_attempt_idx` ON `calendar_cleanups` (`next_attempt_at`);--> statement-breakpoint
ALTER TABLE `event_deliveries` ADD `cleanup_deleted` integer DEFAULT false NOT NULL;