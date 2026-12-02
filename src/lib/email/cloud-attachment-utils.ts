import type { AttachmentContent } from "./attachment-types";
import { attachmentSize, base64MimeBytes, encodedAttachmentBytes, type DirectAttachmentLimits } from "./attachment-limits-utils";
import { getOrCreateSharedAttachmentUrl } from "@/lib/email/shared-attachments";

const MIME_SAFETY_MARGIN_BYTES = 256 * 1024;

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

function formatMegabytes(bytes: number): string {
	return `${(bytes / 1_000_000).toFixed(1).replace(".", ",")} MB`;
}

/**
 * Attaches what the sending provider accepts and turns the rest into 30-day download links
 * (R2), appended to the body, the way Gmail turns big files into Drive links. Files are taken
 * in order, so the first ones stay attachments while they fit.
 */
export async function prepareOutboundAttachments(
	env: CloudflareEnv,
	attachments: AttachmentContent[],
	message: { subject: string; html?: string; text?: string; headers: Record<string, string>; publicOrigin?: string },
	limits: DirectAttachmentLimits,
): Promise<{ attachments: AttachmentContent[]; html?: string; text?: string }> {
	const encoder = new TextEncoder();
	const budget = limits.messageBytes - MIME_SAFETY_MARGIN_BYTES;
	// Bodies go out base64-encoded too (Gmail's raw MIME does that), so count them encoded.
	const bodyBytes = encoder.encode(message.html ?? "").byteLength + encoder.encode(message.text ?? "").byteLength;
	let estimatedSize = base64MimeBytes(bodyBytes) + encoder.encode(message.subject + JSON.stringify(message.headers)).byteLength + 8192;
	let directBytes = 0;
	const direct: AttachmentContent[] = [];
	const linked: { filename: string; size: number; url: string }[] = [];
	for (const attachment of attachments) {
		const size = attachmentSize(attachment);
		const encodedSize = encodedAttachmentBytes(size);
		// Inline images belong to the body: a link cannot stand in for them.
		const inline = attachment.disposition === "inline" && !!attachment.contentId;
		if (inline || (size <= limits.perFileBytes && directBytes + size <= limits.totalBytes && estimatedSize + encodedSize <= budget)) {
			direct.push(attachment);
			directBytes += size;
			estimatedSize += encodedSize;
			continue;
		}
		if (!attachment.storageId) throw new Error("Large attachment was not stored in object storage");
		linked.push({ filename: attachment.filename, size, url: await getOrCreateSharedAttachmentUrl(env, attachment.storageId, message.publicOrigin) });
	}
	if (!linked.length) {
		if (estimatedSize > budget) throw new Error("Message exceeds the sending provider's size limit");
		return { attachments: direct, html: message.html, text: message.text };
	}
	const intro = "Arquivos compartilhados por link (válidos por 30 dias):";
	const textLinks = linked.map((file) => `${file.filename} (${formatMegabytes(file.size)}): ${file.url}`).join("\n");
	const htmlLinks = linked.map((file) => `<li>${escapeHtml(file.filename)} (${formatMegabytes(file.size)}): <a href="${escapeHtml(file.url)}">Baixar arquivo</a></li>`).join("");
	const text = [message.text?.trim(), intro, textLinks].filter(Boolean).join("\n\n");
	const html = `${message.html ?? ""}<div><p>${escapeHtml(intro)}</p><ul>${htmlLinks}</ul></div>`;
	if (estimatedSize + base64MimeBytes(encoder.encode(textLinks + htmlLinks + intro + intro).byteLength) + 4096 > budget) {
		throw new Error("Message exceeds the sending provider's size limit even with download links");
	}
	return { attachments: direct, html, text };
}
