CREATE TABLE "google_calendar_links" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"google_email" text NOT NULL,
	"status" text DEFAULT 'syncing' NOT NULL,
	"sync_token" text,
	"sync_cursor" text DEFAULT '{}' NOT NULL,
	"last_sync_at" bigint,
	"last_error" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "google_calendar_links" ADD CONSTRAINT "google_calendar_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_link_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_event_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_recurring_event_id" text;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_original_start_at" bigint;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_updated_at" bigint;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "google_synced_at" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "google_calendar_links_user_idx" ON "google_calendar_links" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "google_calendar_links_google_email_idx" ON "google_calendar_links" USING btree ("google_email");--> statement-breakpoint
CREATE INDEX "google_calendar_links_status_idx" ON "google_calendar_links" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "calendar_events_google_idx" ON "calendar_events" USING btree ("google_link_id","google_event_id");--> statement-breakpoint
CREATE INDEX "calendar_events_google_series_idx" ON "calendar_events" USING btree ("google_link_id","google_recurring_event_id");
