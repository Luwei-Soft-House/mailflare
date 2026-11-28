CREATE TABLE `gmail_links` (
	`id` varchar(191) NOT NULL,
	`mailbox_id` varchar(191) NOT NULL,
	`google_email` varchar(191) NOT NULL,
	`status` varchar(64) NOT NULL DEFAULT 'syncing',
	`history_id` longtext,
	`sync_cursor` longtext NOT NULL DEFAULT ('{}'),
	`last_sync_at` bigint,
	`last_error` longtext,
	`created_by_user_id` varchar(191),
	`created_at` bigint NOT NULL,
	`updated_at` bigint NOT NULL,
	CONSTRAINT `gmail_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `gmail_links_mailbox_idx` UNIQUE(`mailbox_id`),
	CONSTRAINT `gmail_links_google_email_idx` UNIQUE(`google_email`)
);
--> statement-breakpoint
ALTER TABLE `gmail_links` ADD CONSTRAINT `gmail_links_mailbox_id_mailboxes_id_fk` FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gmail_links` ADD CONSTRAINT `gmail_links_created_by_user_id_users_id_fk` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `messages` ADD `gmail_message_id` varchar(191);--> statement-breakpoint
ALTER TABLE `messages` ADD `gmail_thread_id` longtext;--> statement-breakpoint
CREATE INDEX `gmail_links_status_idx` ON `gmail_links` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `gmail_links_created_by_idx` ON `gmail_links` (`created_by_user_id`);--> statement-breakpoint
CREATE INDEX `messages_gmail_message_idx` ON `messages` (`mailbox_id`,`gmail_message_id`);
