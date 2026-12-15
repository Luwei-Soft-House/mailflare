ALTER TABLE "sessions" ADD COLUMN "flow_session_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "flow_empresa_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "flow_checked_at" bigint;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "flow_user_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_flow_user_idx" ON "users" USING btree ("flow_user_id");