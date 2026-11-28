import type { OutboundProviderMessage } from "@/lib/email/outbound-provider-types";

const CRLF = "\r\n";

function isAscii(value: string): boolean {
	// eslint-disable-next-line no-control-regex
	return /^[\x00-\x7f]*$/.test(value);
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	}
	return btoa(binary);
}

/** Base64 body lines of at most 76 characters (RFC 2045). */
export function wrapBase64(bytes: Uint8Array): string {
	const encoded = bytesToBase64(bytes);
	const lines: string[] = [];
	for (let offset = 0; offset < encoded.length; offset += 76) lines.push(encoded.slice(offset, offset + 76));
	return lines.join(CRLF);
}

/** RFC 2047 encoded words, split on code points so no word exceeds 75 characters. */
export function encodeHeaderWord(value: string): string {
	if (isAscii(value)) return value;
	const words: string[] = [];
	let current = "";
	for (const char of value) {
		const next = current + char;
		if (new TextEncoder().encode(next).byteLength > 45) {
			words.push(current);
			current = char;
		} else {
			current = next;
		}
	}
	if (current) words.push(current);
	return words.map((word) => `=?UTF-8?B?${bytesToBase64(new TextEncoder().encode(word))}?=`).join(`${CRLF} `);
}

/** Encodes the display name of one `Name <address>` entry; bare addresses pass through. */
export function encodeAddress(entry: string): string {
	// Sem regex com quantificadores encadeados: o endereço vem do usuário (CodeQL: ReDoS).
	const trimmed = entry.trim();
	const open = trimmed.lastIndexOf("<");
	if (open < 0 || !trimmed.endsWith(">")) return trimmed;
	const address = trimmed.slice(open + 1, -1);
	if (!address || address.includes("<") || address.includes(">")) return trimmed;
	let name = trimmed.slice(0, open).trim();
	if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1);
	if (!name) return `<${address}>`;
	if (!isAscii(name)) return `${encodeHeaderWord(name)} <${address}>`;
	return /[()<>@,;:\\".[\]]/.test(name) ? `"${name.replace(/(["\\])/g, "\\$1")}" <${address}>` : `${name} <${address}>`;
}

function addressHeader(name: string, entries: readonly string[] | undefined): string[] {
	return entries?.length ? [`${name}: ${entries.map(encodeAddress).join(`,${CRLF} `)}`] : [];
}

function quoteParameter(value: string): string {
	return `"${value.replace(/[\r\n]/g, " ").replace(/(["\\])/g, "\\$1")}"`;
}

function filenameParameters(filename: string): string {
	if (isAscii(filename)) return `filename=${quoteParameter(filename)}`;
	return `filename=${quoteParameter(encodeHeaderWord(filename).replace(/\r\n /g, ""))}; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

type Part = { headers: string[]; body: string };

function textPart(type: "text/plain" | "text/html", content: string): Part {
	return {
		headers: [`Content-Type: ${type}; charset=UTF-8`, "Content-Transfer-Encoding: base64"],
		body: wrapBase64(new TextEncoder().encode(content)),
	};
}

function multipart(subtype: "mixed" | "related" | "alternative", parts: Part[], boundary: string): Part {
	const body = parts.map((part) => `--${boundary}${CRLF}${part.headers.join(CRLF)}${CRLF}${CRLF}${part.body}${CRLF}`).join("") + `--${boundary}--`;
	return { headers: [`Content-Type: multipart/${subtype}; boundary="${boundary}"`], body };
}

/**
 * Builds the RFC 5322 message Gmail sends as-is, from the same fields the other providers
 * receive: text and HTML as alternatives, inline images related to the HTML, files mixed in.
 * Bcc stays in the headers on purpose: Gmail delivers to it and strips it from the copies.
 */
export function buildRawMime(
	message: OutboundProviderMessage,
	options: { messageId: string; date?: Date; boundary?: (index: number) => string },
): Uint8Array {
	let counter = 0;
	const boundary = () => options.boundary?.(counter++) ?? `=_mailflare_${crypto.randomUUID().replace(/-/g, "")}`;
	const attachments = message.attachments ?? [];
	const inline = attachments.filter((attachment) => attachment.disposition === "inline" && attachment.contentId);
	const files = attachments.filter((attachment) => !inline.includes(attachment));

	const bodies: Part[] = [];
	if (message.text !== undefined && message.text !== null) bodies.push(textPart("text/plain", message.text));
	if (message.html !== undefined && message.html !== null) bodies.push(textPart("text/html", message.html));
	if (!bodies.length) bodies.push(textPart("text/plain", ""));
	let root: Part = bodies.length > 1 ? multipart("alternative", bodies, boundary()) : bodies[0];

	if (inline.length) {
		root = multipart("related", [root, ...inline.map((attachment) => ({
			headers: [
				`Content-Type: ${attachment.type || "application/octet-stream"}`,
				"Content-Transfer-Encoding: base64",
				`Content-Disposition: inline; ${filenameParameters(attachment.filename)}`,
				`Content-ID: <${String(attachment.contentId).replace(/^<|>$/g, "")}>`,
			],
			body: wrapBase64(new Uint8Array(attachment.content)),
		}))], boundary());
	}
	if (files.length) {
		root = multipart("mixed", [root, ...files.map((attachment) => ({
			headers: [
				`Content-Type: ${attachment.type || "application/octet-stream"}`,
				"Content-Transfer-Encoding: base64",
				`Content-Disposition: attachment; ${filenameParameters(attachment.filename)}`,
			],
			body: wrapBase64(new Uint8Array(attachment.content)),
		}))], boundary());
	}

	const reserved = new Set(["from", "to", "cc", "bcc", "subject", "date", "message-id", "mime-version", "content-type", "content-transfer-encoding"]);
	const extra = Object.entries(message.headers ?? {})
		.filter(([name, value]) => !reserved.has(name.toLowerCase()) && /^[!-9;-~]+$/.test(name) && typeof value === "string")
		.map(([name, value]) => `${name}: ${isAscii(value) ? value.replace(/\r?\n(?![ \t])/g, " ") : encodeHeaderWord(value)}`);

	const headers = [
		`From: ${encodeAddress(message.from)}`,
		...addressHeader("To", message.to),
		...addressHeader("Cc", message.cc),
		...addressHeader("Bcc", message.bcc),
		`Subject: ${encodeHeaderWord(message.subject.replace(/[\r\n]+/g, " "))}`,
		`Date: ${(options.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
		`Message-ID: ${options.messageId}`,
		...extra,
		"MIME-Version: 1.0",
		...root.headers,
	];
	return new TextEncoder().encode(`${headers.join(CRLF)}${CRLF}${CRLF}${root.body}${CRLF}`);
}
