import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { requireSessionUser } from "@/lib/api/auth";
import { getOutboundAttachmentMaxMb } from "@/lib/email/attachment-policy";
import { directAttachmentLimits, directFileThresholdBytes } from "@/lib/email/attachment-limits-utils";
import { getOutboundProviderConfig } from "@/lib/email/outbound-provider";
import type { OutboundProviderConfig } from "@/lib/email/outbound-provider-types";
import { resolveMailboxOutboundProvider } from "@/lib/gmail/outbound";
import { getMailboxAccessLevel } from "@/lib/mailboxes/access";

/**
 * The composer's attachment rules for the mailbox it sends from: the admin's total, and the
 * size above which a file goes out as a download link instead (null when every file within
 * the total is attached directly, as with Gmail, Resend and SES).
 */
export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const url = new URL(request.url);
	const mailboxId = url.searchParams.get("mailboxId");
	const from = url.searchParams.get("from") ?? "";
	let provider: OutboundProviderConfig["provider"] = "cloudflare";
	if (mailboxId && (await getMailboxAccessLevel(getDb(env), auth.user, mailboxId))) {
		try {
			provider = (await resolveMailboxOutboundProvider(env, { mailboxId, from }, getOutboundProviderConfig)).provider;
		} catch {
			// A domain that cannot send keeps the strictest rule; sending itself reports the problem.
		}
	}
	const maxMb = await getOutboundAttachmentMaxMb(env);
	const threshold = directFileThresholdBytes(directAttachmentLimits(provider));
	return Response.json(
		{ maxMb, provider, linkThresholdBytes: threshold < maxMb * 1_000_000 ? threshold : null },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
