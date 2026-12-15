ALTER TABLE `sessions` ADD `flow_session_id` longtext;--> statement-breakpoint
ALTER TABLE `sessions` ADD `flow_empresa_id` longtext;--> statement-breakpoint
ALTER TABLE `sessions` ADD `flow_checked_at` bigint;--> statement-breakpoint
ALTER TABLE `users` ADD `flow_user_id` varchar(191);--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_flow_user_idx` UNIQUE(`flow_user_id`);