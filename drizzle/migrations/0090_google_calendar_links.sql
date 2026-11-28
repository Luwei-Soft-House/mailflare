CREATE TABLE `google_calendar_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`google_email` text NOT NULL,
	`status` text DEFAULT 'syncing' NOT NULL,
	`sync_token` text,
	`sync_cursor` text DEFAULT '{}' NOT NULL,
	`last_sync_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `google_calendar_links_user_idx` ON `google_calendar_links` (`user_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `google_calendar_links_google_email_idx` ON `google_calendar_links` (`google_email`);
--> statement-breakpoint
CREATE INDEX `google_calendar_links_status_idx` ON `google_calendar_links` (`status`,`updated_at`);
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_link_id` text;
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_event_id` text;
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_recurring_event_id` text;
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_original_start_at` integer;
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_updated_at` integer;
--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_synced_at` integer;
--> statement-breakpoint
CREATE INDEX `calendar_events_google_idx` ON `calendar_events` (`google_link_id`,`google_event_id`);
--> statement-breakpoint
CREATE INDEX `calendar_events_google_series_idx` ON `calendar_events` (`google_link_id`,`google_recurring_event_id`);
