-- Attachments up to 50 MB: installations still at the former 25 MB default move to the new one.
UPDATE "app_settings" SET "outbound_attachment_max_mb" = 50 WHERE "outbound_attachment_max_mb" = 25;
