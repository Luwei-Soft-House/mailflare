import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { messages } from "@/db/schema";
import { storeMessageAttachments } from "@/lib/email/attachments";
import { deleteMessageWithObjects } from "@/lib/email/message-cleanup";
import { buildSnippet, parseRawMime } from "@/lib/email/parse";
import { resolveThreadId } from "@/lib/email/threading";
import { upsertContactFromAddress } from "@/lib/contacts/service";
import { newId } from "@/lib/ids";
import { getImportMessagePlacement } from "./destination";
import type { ImportDestination } from "./destination-types";
import { applyImportHints, getImportMessageHints } from "./message-hints-utils";
import type { ImportMailboxResult, ImportMessageInput } from "./types";
import type { GmailImportPlacement, ImportedGmailMessage } from "./gmail-import-types";
import { SYNCABLE_STATUSES } from "@/lib/gmail/sync-utils";

export async function importMessagesToMailbox(
	env: CloudflareEnv,
	input: {
		userId: string;
		mailboxId: string;
		destination: ImportDestination;
		messages: ImportMessageInput[];
	},
): Promise<ImportMailboxResult> {
	const result: ImportMailboxResult = { imported: 0, skipped: 0, errors: [] };
	for (const message of input.messages) {
		try {
			const imported = await importMessageToMailbox(env, {
				userId: input.userId,
				mailboxId: input.mailboxId,
				destination: input.destination,
				filename: message.filename,
				raw: message.raw,
				read: message.read,
				starred: message.starred,
			});
			if (imported) {
				result.imported += 1;
			} else {
				result.skipped += 1;
			}
		} catch (error) {
			result.skipped += 1;
			result.errors.push(`${message.filename}: ${describeImportError(error)}`);
		}
	}
	return result;
}

/**
 * Stores one message fetched from a mailbox linked to Gmail through the same path as every
 * other import (parse, threading, raw MIME and attachments in R2, contacts). The Gmail labels
 * decide where it lands instead of an import destination. A message the mailbox already has
 * (matched by Gmail id, then by Message-ID) is linked to its Gmail id and takes Gmail's
 * placement; only a newly stored message is returned.
 */
export async function importGmailMessage(
	env: CloudflareEnv,
	input: { userId: string; mailboxId: string; raw: ArrayBuffer; gmail: GmailImportPlacement },
): Promise<ImportedGmailMessage | null> {
	return importMessageToMailbox(env, {
		userId: input.userId,
		mailboxId: input.mailboxId,
		destination: { type: "system", section: "inbox" },
		filename: `gmail-${input.gmail.messageId}`,
		raw: input.raw,
		gmail: input.gmail,
	});
}

async function importMessageToMailbox(
	env: CloudflareEnv,
	input: {
		userId: string;
		mailboxId: string;
		destination: ImportDestination;
		filename: string;
		raw: ArrayBuffer;
		read?: boolean;
		starred?: boolean;
		gmail?: GmailImportPlacement;
	},
): Promise<ImportedGmailMessage | null> {
	const db = getDb(env);
	if (input.gmail) {
		const [mirrored] = await db
			.select({ id: messages.id })
			.from(messages)
			.where(and(eq(messages.mailboxId, input.mailboxId), eq(messages.gmailMessageId, input.gmail.messageId)))
			.limit(1);
		if (mirrored) return null;
	}
	const parsed = await parseRawMime(input.raw);
	const providerMessageId = parsed.messageId ?? `import:${input.filename}:${input.raw.byteLength}`;

	const [existing] = await db
		.select({ id: messages.id, read: messages.read, starred: messages.starred, status: messages.status })
		.from(messages)
		.where(and(eq(messages.mailboxId, input.mailboxId), eq(messages.providerMessageId, providerMessageId)))
		.limit(1);
	if (existing && input.gmail) {
		// Already here (sent from this app, or received before the link): remember which Gmail copy
		// it is and take Gmail's placement, as a later label change would. Queued, scheduled,
		// draft and failed sends keep their status, and a copy Gmail only files as sent stays put.
		const syncable = (SYNCABLE_STATUSES as readonly string[]).includes(existing.status);
		const keepStatus = !syncable || (input.gmail.status === "sent" && existing.status !== "sent");
		await db
			.update(messages)
			.set({
				gmailMessageId: input.gmail.messageId,
				gmailThreadId: input.gmail.threadId,
				read: input.gmail.read,
				starred: input.gmail.starred,
				...(keepStatus ? {} : { direction: input.gmail.direction, status: input.gmail.status, folderId: input.gmail.folderId }),
			})
			.where(and(eq(messages.id, existing.id), isNull(messages.gmailMessageId)));
		return null;
	}
	if (existing) {
		// Re-imports only add read/starred state, so local changes are never undone.
		const read = existing.read || input.read === true;
		const starred = existing.starred || input.starred === true;
		if (read !== existing.read || starred !== existing.starred) {
			await db.update(messages).set({ read, starred }).where(eq(messages.id, existing.id));
		}
		return null;
	}

	const messageId = newId("msg");
	const rawR2Key = `imports/${messageId}.eml`;
	const fromAddr = parsed.fromAddr ?? "unknown";
	const toAddr = parsed.toAddr ?? "";
	const createdAt = parsed.date ?? new Date();
	const hints = getImportMessageHints(input.raw);
	const placement = input.gmail
		? { direction: input.gmail.direction, status: input.gmail.status, folderId: input.gmail.folderId }
		: getImportMessagePlacement(applyImportHints(input.destination, hints));
	const read = input.gmail?.read ?? input.read ?? hints.read ?? placement.direction === "outbound";
	const starred = input.gmail?.starred ?? input.starred ?? hints.starred ?? false;

	const threadId = await resolveThreadId(db, {
		mailboxId: input.mailboxId,
		messageId: parsed.messageId,
		inReplyTo: parsed.inReplyTo,
		references: parsed.references,
	});
	await db.insert(messages).values({
		id: messageId,
		userId: input.userId,
		mailboxId: input.mailboxId,
		folderId: placement.folderId,
		direction: placement.direction,
		providerMessageId,
		fromAddr,
		toAddr,
		ccAddr: parsed.ccAddr,
		replyTo: parsed.replyTo,
		subject: parsed.subject,
		snippet: buildSnippet(parsed.text, parsed.html),
		textBody: parsed.text,
		htmlBody: parsed.html,
		rawR2Key,
		status: placement.status,
		read,
		starred,
		threadId,
		inReplyTo: parsed.inReplyTo,
		references: parsed.references.length ? parsed.references.join(" ") : null,
		...(input.gmail ? { gmailMessageId: input.gmail.messageId, gmailThreadId: input.gmail.threadId } : {}),
		createdAt,
	});

	try {
		await env.BUCKET.put(rawR2Key, input.raw, {
			httpMetadata: { contentType: "message/rfc822" },
		});
		await storeMessageAttachments(env, messageId, parsed.attachments, { validate: false });
	} catch (error) {
		await deleteMessageWithObjects(env, db, messageId, rawR2Key);
		throw error;
	}

	// The contact is a by-product: the message is already stored, so a failed update must not discard it.
	await upsertContactFromAddress(env, {
		userId: input.userId,
		address: placement.direction === "outbound" ? toAddr : fromAddr,
		source: placement.direction === "outbound" ? "outbound" : "inbound",
	}).catch((error) => console.error("Import contact update failed", input.filename, describeImportError(error)));

	return {
		id: messageId,
		direction: placement.direction,
		status: placement.status,
		fromAddr,
		toAddr,
		ccAddr: parsed.ccAddr ?? null,
		subject: parsed.subject ?? null,
		threadId,
	};
}

/**
 * Drizzle wraps driver errors as "Failed query: <sql> params: <values>", which
 * hides the reason and repeats message data; the driver's own message is on `cause`.
 */
export function describeImportError(error: unknown): string {
	if (!(error instanceof Error)) return "Import failed";
	return error.cause instanceof Error && error.message.startsWith("Failed query") ? error.cause.message : error.message;
}
