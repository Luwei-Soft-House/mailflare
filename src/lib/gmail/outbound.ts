import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { messages } from "@/db/schema";
import { getEmailAddress } from "@/lib/email/address";
import type { OutboundProviderConfig, OutboundProviderMessage, OutboundProviderResult } from "@/lib/email/outbound-provider-types";
import { getGmailLink } from "./links";
import { gmailClientForAddress } from "./oauth";
import { buildRawMime } from "./mime-utils";
import { chooseOutboundRoute } from "./sync-utils";

/**
 * The provider for a message sent from `mailboxId`: Gmail when the mailbox is linked to a
 * Google account, otherwise the sending provider of the From domain.
 */
export async function resolveMailboxOutboundProvider(
	env: CloudflareEnv,
	input: { mailboxId: string; from: string; inReplyTo?: string | null },
	domainProvider: (env: CloudflareEnv, from: string) => Promise<OutboundProviderConfig>,
): Promise<OutboundProviderConfig> {
	const route = chooseOutboundRoute(await getGmailLink(env, input.mailboxId));
	if (route.provider === "domain") return domainProvider(env, input.from);
	return { provider: "gmail", googleEmail: route.googleEmail, threadId: await findGmailThreadId(env, input.mailboxId, input.inReplyTo) };
}

/** The Gmail thread of the message being answered, so Gmail files the reply in the same conversation. */
async function findGmailThreadId(env: CloudflareEnv, mailboxId: string, inReplyTo: string | null | undefined): Promise<string | null> {
	const id = inReplyTo?.trim().replace(/^<|>$/g, "");
	if (!id) return null;
	const [row] = await getDb(env)
		.select({ threadId: messages.gmailThreadId })
		.from(messages)
		.where(and(eq(messages.mailboxId, mailboxId), inArray(messages.providerMessageId, [id, `<${id}>`]), isNotNull(messages.gmailThreadId)))
		.limit(1);
	return row?.threadId ?? null;
}

function mintMessageId(from: string): string {
	const domain = getEmailAddress(from).split("@")[1] || "mailflare.local";
	return `<${crypto.randomUUID()}@${domain}>`;
}

export async function sendWithGmail(
	env: CloudflareEnv,
	config: Extract<OutboundProviderConfig, { provider: "gmail" }>,
	message: OutboundProviderMessage,
): Promise<OutboundProviderResult> {
	const client = await gmailClientForAddress(env, config.googleEmail);
	const messageId = message.headers?.["Message-ID"] ?? mintMessageId(message.from);
	const sent = await client.sendRawMessage(buildRawMime(message, { messageId }), config.threadId);
	// Gmail may replace the Message-ID; replies will name the one it delivered.
	const delivered = await client.getMessageIdHeader(sent.id).catch(() => null);
	return { messageId: delivered ?? messageId, gmailMessageId: sent.id, gmailThreadId: sent.threadId };
}
