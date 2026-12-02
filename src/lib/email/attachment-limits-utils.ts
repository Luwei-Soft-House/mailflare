import type { AttachmentContent } from "./attachment-types";
import type { OutboundProviderConfig } from "./outbound-provider-types";

/**
 * How much of a message each sending provider takes as real attachments. Files beyond these
 * go out as 30-day download links instead, as Gmail does with Drive links over 25 MB.
 *
 * - `perFileBytes`: the largest single file attached directly.
 * - `totalBytes`: the most raw attachment bytes in one message.
 * - `messageBytes`: the provider's cap on the encoded message (base64 grows files by a third).
 */
export type DirectAttachmentLimits = { perFileBytes: number; totalBytes: number; messageBytes: number };

const MIB = 1024 * 1024;

export const DIRECT_ATTACHMENT_LIMITS: Record<OutboundProviderConfig["provider"], DirectAttachmentLimits> = {
	// Email Routing's send binding: 5 MiB per message, encoding included.
	cloudflare: { perFileBytes: 3_000_000, totalBytes: Number.POSITIVE_INFINITY, messageBytes: 5 * MIB },
	// Gmail's own rule: 25 MB of attachments; users.messages.send takes up to 35 MB uploads.
	gmail: { perFileBytes: 25_000_000, totalBytes: 25_000_000, messageBytes: 35 * MIB },
	// Resend: 40 MB per email after base64 encoding.
	resend: { perFileBytes: 40_000_000, totalBytes: Number.POSITIVE_INFINITY, messageBytes: 40_000_000 },
	// SES v2: 40 MB per message, encoding included.
	ses: { perFileBytes: 40 * MIB, totalBytes: Number.POSITIVE_INFINITY, messageBytes: 40 * MIB },
};

export function directAttachmentLimits(provider: OutboundProviderConfig["provider"]): DirectAttachmentLimits {
	return DIRECT_ATTACHMENT_LIMITS[provider] ?? DIRECT_ATTACHMENT_LIMITS.cloudflare;
}

/** Bytes of base64 for `size` bytes, wrapped at 76 characters per CRLF line as MIME writes it. */
export function base64MimeBytes(size: number): number {
	const encoded = Math.ceil(size / 3) * 4;
	return encoded + Math.ceil(encoded / 76) * 2;
}

/** Bytes a file takes in the message: wrapped base64 plus room for its MIME part headers. */
export function encodedAttachmentBytes(size: number): number {
	return base64MimeBytes(size) + 2048;
}

/**
 * The largest file that is sure to be attached directly on its own, for the composer's
 * warning: below it a file is attached, above it it becomes a link.
 */
export function directFileThresholdBytes(limits: DirectAttachmentLimits): number {
	const byMessage = Math.floor(((limits.messageBytes - 256 * 1024 - 64 * 1024) * 3 * 76) / (4 * 78));
	return Math.min(limits.perFileBytes, limits.totalBytes, byMessage);
}

/** An attachment's size, whether or not its bytes are loaded. */
export function attachmentSize(attachment: Pick<AttachmentContent, "content" | "size" | "deferred">): number {
	return attachment.deferred ? attachment.size ?? 0 : attachment.content.byteLength;
}
