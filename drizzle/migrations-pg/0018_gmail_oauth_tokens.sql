CREATE TABLE "gmail_oauth_tokens" (
	"link_id" text PRIMARY KEY NOT NULL,
	"refresh_token" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gmail_oauth_tokens" ADD CONSTRAINT "gmail_oauth_tokens_link_id_gmail_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."gmail_links"("id") ON DELETE cascade ON UPDATE no action;