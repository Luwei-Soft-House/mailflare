import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appSettings } from "@/db/schema";

// Files a provider cannot attach go out as download links (as Gmail does with Drive), so the
// total can pass any provider's cap. Uploads stream to the bucket and only attached files are
// read into memory, which keeps 50 MB inside a Worker's 128 MB.
export const DEFAULT_OUTBOUND_ATTACHMENT_MAX_MB = 50;
export const MAX_OUTBOUND_ATTACHMENT_MAX_MB = 50;
export const CLOUD_ATTACHMENT_THRESHOLD_BYTES = 3_000_000;

export async function getOutboundAttachmentMaxMb(env: CloudflareEnv): Promise<number> {
	const [settings] = await getDb(env)
		.select({ maxMb: appSettings.outboundAttachmentMaxMb })
		.from(appSettings)
		.where(eq(appSettings.id, "default"))
		.limit(1);
	return settings?.maxMb ?? DEFAULT_OUTBOUND_ATTACHMENT_MAX_MB;
}
