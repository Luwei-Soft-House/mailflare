CREATE TABLE `google_calendar_links` (
	`id` varchar(191) NOT NULL,
	`user_id` varchar(191) NOT NULL,
	`google_email` varchar(191) NOT NULL,
	`status` varchar(64) NOT NULL DEFAULT 'syncing',
	`sync_token` longtext,
	`sync_cursor` longtext NOT NULL DEFAULT ('{}'),
	`last_sync_at` bigint,
	`last_error` longtext,
	`created_at` bigint NOT NULL,
	`updated_at` bigint NOT NULL,
	CONSTRAINT `google_calendar_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `google_calendar_links_user_idx` UNIQUE(`user_id`),
	CONSTRAINT `google_calendar_links_google_email_idx` UNIQUE(`google_email`)
);
--> statement-breakpoint
ALTER TABLE `google_calendar_links` ADD CONSTRAINT `google_calendar_links_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_link_id` varchar(191);--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_event_id` varchar(191);--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_recurring_event_id` varchar(191);--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_original_start_at` bigint;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_updated_at` bigint;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `google_synced_at` bigint;--> statement-breakpoint
CREATE INDEX `google_calendar_links_status_idx` ON `google_calendar_links` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `calendar_events_google_idx` ON `calendar_events` (`google_link_id`,`google_event_id`);--> statement-breakpoint
CREATE INDEX `calendar_events_google_series_idx` ON `calendar_events` (`google_link_id`,`google_recurring_event_id`);
