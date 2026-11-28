import type { AwsConfig } from "@/lib/aws/aws-types";

export type SendingProvider = "none" | "cloudflare" | "resend" | "ses";

export type OutboundProviderConfig =
	| { provider: "cloudflare" }
	| { provider: "resend"; apiKey: string }
	| { provider: "ses"; config: AwsConfig }
	/** The sending mailbox is linked to Google Workspace: Gmail sends it and keeps the copy in Sent. */
	| { provider: "gmail"; googleEmail: string; threadId?: string | null };

export type OutboundProviderResult = {
	messageId: string;
	/** Set when Gmail sent the message, so the sync recognises the copy it finds in Sent. */
	gmailMessageId?: string;
	gmailThreadId?: string;
};

export type OutboundProviderAttachment = {
	filename: string;
	type: string;
	content: ArrayBuffer;
	disposition: "attachment" | "inline";
	contentId?: string | null;
};

export type OutboundProviderMessage = {
	from: string;
	to: string[];
	cc?: string[];
	bcc?: string[];
	subject: string;
	html?: string;
	text?: string;
	headers?: Record<string, string>;
	attachments?: OutboundProviderAttachment[];
};

export type ResendKeyStatus = {
	configured: boolean;
	/** Where the key in use comes from; the key itself never leaves the server. */
	source: "settings" | "environment" | null;
};
