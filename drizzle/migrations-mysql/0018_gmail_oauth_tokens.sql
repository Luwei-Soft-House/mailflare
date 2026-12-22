CREATE TABLE `gmail_oauth_tokens` (
	`link_id` varchar(191) NOT NULL,
	`refresh_token` longtext NOT NULL,
	`scope` longtext NOT NULL DEFAULT (''),
	`created_at` bigint NOT NULL,
	`updated_at` bigint NOT NULL,
	CONSTRAINT `gmail_oauth_tokens_link_id` PRIMARY KEY(`link_id`)
);
--> statement-breakpoint
ALTER TABLE `gmail_oauth_tokens` ADD CONSTRAINT `gmail_oauth_tokens_link_id_gmail_links_id_fk` FOREIGN KEY (`link_id`) REFERENCES `gmail_links`(`id`) ON DELETE cascade ON UPDATE no action;