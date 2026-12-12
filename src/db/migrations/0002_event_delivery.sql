CREATE TABLE `calendar_destinations` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `calendar_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_destinations_account_calendar_idx` ON `calendar_destinations` (`account_id`,`calendar_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_destinations_active_account_idx` ON `calendar_destinations` (`account_id`) WHERE "calendar_destinations"."enabled" = 1;--> statement-breakpoint
CREATE TABLE `event_deliveries` (
	`destination_id` text NOT NULL,
	`source_event_id` text NOT NULL,
	`provider_event_id` text,
	`generation` integer DEFAULT 0 NOT NULL,
	`applied_version` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`lease_id` text,
	`lease_until` integer,
	`last_error` text,
	PRIMARY KEY(`destination_id`, `source_event_id`),
	FOREIGN KEY (`destination_id`) REFERENCES `calendar_destinations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_event_id`) REFERENCES `source_events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `event_deliveries_next_attempt_idx` ON `event_deliveries` (`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `event_deliveries_source_idx` ON `event_deliveries` (`source_event_id`);--> statement-breakpoint
CREATE TABLE `received_event_batches` (
	`end_user_id` text NOT NULL,
	`source` text NOT NULL,
	`batch_id` text NOT NULL,
	`hash` text NOT NULL,
	`received_at` integer NOT NULL,
	PRIMARY KEY(`end_user_id`, `source`, `batch_id`),
	FOREIGN KEY (`end_user_id`) REFERENCES `end_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `source_events` (
	`id` text PRIMARY KEY NOT NULL,
	`end_user_id` text NOT NULL,
	`source` text NOT NULL,
	`uid` text NOT NULL,
	`version` integer NOT NULL,
	`event` text,
	FOREIGN KEY (`end_user_id`) REFERENCES `end_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_events_user_source_uid_idx` ON `source_events` (`end_user_id`,`source`,`uid`);