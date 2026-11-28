CREATE TABLE "gmail_links" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"google_email" text NOT NULL,
	"status" text DEFAULT 'syncing' NOT NULL,
	"history_id" text,
	"sync_cursor" text DEFAULT '{}' NOT NULL,
	"last_sync_at" bigint,
	"last_error" text,
	"created_by_user_id" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gmail_links" ADD CONSTRAINT "gmail_links_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gmail_links" ADD CONSTRAINT "gmail_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "gmail_message_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "gmail_thread_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "gmail_links_mailbox_idx" ON "gmail_links" USING btree ("mailbox_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gmail_links_google_email_idx" ON "gmail_links" USING btree ("google_email");--> statement-breakpoint
CREATE INDEX "gmail_links_status_idx" ON "gmail_links" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "gmail_links_created_by_idx" ON "gmail_links" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "messages_gmail_message_idx" ON "messages" USING btree ("mailbox_id","gmail_message_id");
