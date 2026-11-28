CREATE TABLE `gmail_links` (
	`id` text PRIMARY KEY NOT NULL,
	`mailbox_id` text NOT NULL,
	`google_email` text NOT NULL,
	`status` text DEFAULT 'syncing' NOT NULL,
	`history_id` text,
	`sync_cursor` text DEFAULT '{}' NOT NULL,
	`last_sync_at` integer,
	`last_error` text,
	`created_by_user_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gmail_links_mailbox_idx` ON `gmail_links` (`mailbox_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `gmail_links_google_email_idx` ON `gmail_links` (`google_email`);
--> statement-breakpoint
CREATE INDEX `gmail_links_status_idx` ON `gmail_links` (`status`,`updated_at`);
--> statement-breakpoint
CREATE INDEX `gmail_links_created_by_idx` ON `gmail_links` (`created_by_user_id`);
--> statement-breakpoint
ALTER TABLE `messages` ADD `gmail_message_id` text;
--> statement-breakpoint
ALTER TABLE `messages` ADD `gmail_thread_id` text;
--> statement-breakpoint
CREATE INDEX `messages_gmail_message_idx` ON `messages` (`mailbox_id`,`gmail_message_id`);
