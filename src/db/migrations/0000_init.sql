CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`application_id` text NOT NULL,
	`name` text NOT NULL,
	`key_prefix` text NOT NULL,
	`key_hash` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`last_used_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `api_keys_application_idx` ON `api_keys` (`application_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_key_hash_idx` ON `api_keys` (`key_hash`);--> statement-breakpoint
CREATE TABLE `applications` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`owner_email` text NOT NULL,
	`rate_limit_tier` text DEFAULT 'free' NOT NULL,
	`webhook_secret` text NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`application_id` text NOT NULL,
	`end_user_id` text,
	`actor` text,
	`action` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`metadata` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audit_log_application_created_idx` ON `audit_log` (`application_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `calendar_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`end_user_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_account_id` text,
	`email` text,
	`display_name` text,
	`access_token_enc` text,
	`refresh_token_enc` text,
	`access_token_exp` integer,
	`scopes` text DEFAULT '[]' NOT NULL,
	`caldav_server_url` text,
	`status` text DEFAULT 'active' NOT NULL,
	`refresh_fail_count` integer DEFAULT 0 NOT NULL,
	`last_refresh_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`end_user_id`) REFERENCES `end_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_accounts_provider_account_idx` ON `calendar_accounts` (`end_user_id`,`provider`,`provider_account_id`);--> statement-breakpoint
CREATE INDEX `calendar_accounts_status_exp_idx` ON `calendar_accounts` (`status`,`access_token_exp`);--> statement-breakpoint
CREATE INDEX `calendar_accounts_provider_idx` ON `calendar_accounts` (`provider`);--> statement-breakpoint
CREATE TABLE `calendars` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_account_id` text NOT NULL,
	`provider_calendar_id` text NOT NULL,
	`name` text,
	`color` text,
	`is_primary` integer DEFAULT false NOT NULL,
	`read_only` integer DEFAULT false NOT NULL,
	`timezone` text,
	`raw` text DEFAULT '{}' NOT NULL,
	`etag` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`calendar_account_id`) REFERENCES `calendar_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendars_account_provider_idx` ON `calendars` (`calendar_account_id`,`provider_calendar_id`);--> statement-breakpoint
CREATE TABLE `end_users` (
	`id` text PRIMARY KEY NOT NULL,
	`application_id` text NOT NULL,
	`external_id` text NOT NULL,
	`email` text,
	`display_name` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `end_users_application_external_idx` ON `end_users` (`application_id`,`external_id`);--> statement-breakpoint
CREATE INDEX `end_users_application_email_idx` ON `end_users` (`application_id`,`email`);--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
	`key` text PRIMARY KEY NOT NULL,
	`application_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`response_status` integer,
	`response_body` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sync_state` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_account_id` text NOT NULL,
	`provider_calendar_id` text NOT NULL,
	`sync_token` text,
	`last_sync_at` integer,
	`next_sync_at` integer,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`calendar_account_id`) REFERENCES `calendar_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_state_account_calendar_idx` ON `sync_state` (`calendar_account_id`,`provider_calendar_id`);--> statement-breakpoint
CREATE TABLE `watches` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_account_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_channel_id` text NOT NULL,
	`provider_resource_id` text,
	`secret` text NOT NULL,
	`expires_at` integer NOT NULL,
	`renewed_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`calendar_account_id`) REFERENCES `calendar_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watches_channel_id_idx` ON `watches` (`provider_channel_id`);--> statement-breakpoint
CREATE INDEX `watches_expires_at_idx` ON `watches` (`expires_at`);--> statement-breakpoint
CREATE TABLE `outbound_webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`application_id` text NOT NULL,
	`end_user_id` text,
	`target_url` text NOT NULL,
	`event_types` text NOT NULL,
	`secret` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`last_success_at` integer,
	`fail_count` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`end_user_id`) REFERENCES `end_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `outbound_webhooks_application_idx` ON `outbound_webhooks` (`application_id`);--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`outbound_webhook_id` text NOT NULL,
	`payload` text NOT NULL,
	`signature` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`response_code` integer,
	`response_body` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`delivered_at` integer,
	FOREIGN KEY (`outbound_webhook_id`) REFERENCES `outbound_webhooks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhook_deliveries_status_next_idx` ON `webhook_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `webhook_deliveries_webhook_idx` ON `webhook_deliveries` (`outbound_webhook_id`);--> statement-breakpoint
CREATE TABLE `provider_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`provider_channel_id` text NOT NULL,
	`message_id` text,
	`received_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`processed_at` integer,
	`payload` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_webhook_events_dedup_idx` ON `provider_webhook_events` (`provider`,`provider_channel_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `rate_limit_buckets` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL
);
