CREATE TABLE `gmail_oauth_tokens` (
	`link_id` text PRIMARY KEY NOT NULL,
	`refresh_token` text NOT NULL,
	`scope` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`link_id`) REFERENCES `gmail_links`(`id`) ON UPDATE no action ON DELETE cascade
);
