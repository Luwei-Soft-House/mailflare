ALTER TABLE `sessions` ADD `flow_session_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `flow_empresa_id` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `flow_checked_at` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `flow_user_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `users_flow_user_idx` ON `users` (`flow_user_id`);