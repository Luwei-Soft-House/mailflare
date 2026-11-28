import { and, eq, inArray, isNotNull, lt, or } from "drizzle-orm";
import { getDb } from "@/db";
import { folders, gmailLinks, mailboxes, messages } from "@/db/schema";
import { isMissingColumnError, isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { describeImportError, importGmailMessage } from "@/lib/import/service";
import { GmailClient, isHistoryExpiredError, isPermanentGmailError } from "./api";
import { base64UrlDecode } from "./auth-utils";
import type { GmailLabel, GmailLocalState, GmailQueueMessage, GmailSyncCursor } from "./gmail-types";
import {
	GMAIL_CHUNK_SIZE,
	GMAIL_HISTORY_PAGE_SIZE,
	SYNCABLE_STATUSES,
	advanceHistoryCursor,
	chunkIds,
	collectHistoryChanges,
	initialSyncQuery,
	isEmptyLabelPlan,
	mapGmailLabels,
	parseSyncCursor,
	planGmailLabelChanges,
	restartCursor,
	userLabelMap,
} from "./sync-utils";

type LinkRow = typeof gmailLinks.$inferSelect;
type Db = ReturnType<typeof getDb>;

/** A sync chunk that has not reported back for this long is taken over by the next cron tick. */
const STALE_SYNC_MS = 15 * 60 * 1000;
/** Messages per push queue message. */
const PUSH_BATCH = 25;
const MAX_ERROR_LENGTH = 500;

export function isGmailQueueMessage(payload: unknown): payload is GmailQueueMessage {
	if (typeof payload !== "object" || payload === null) return false;
	const body = payload as { kind?: unknown; linkId?: unknown; mailboxId?: unknown; messageIds?: unknown };
	if (body.kind === "gmail.sync") return typeof body.linkId === "string";
	if (body.kind === "gmail.push") return typeof body.mailboxId === "string" && Array.isArray(body.messageIds);
	return false;
}

export async function enqueueGmailSync(env: CloudflareEnv, linkId: string): Promise<void> {
	await env.OUTBOUND_QUEUE.send({ kind: "gmail.sync", linkId } satisfies GmailQueueMessage);
}

function errorText(error: unknown): string {
	return describeImportError(error).slice(0, MAX_ERROR_LENGTH);
}

/**
 * Marks a link as syncing unless a chunk is already running, so cron ticks and "sync now"
 * never start two chains. True when the caller should queue the first chunk.
 */
export async function claimGmailSync(env: CloudflareEnv, linkId: string, now = new Date()): Promise<boolean> {
	const claimed = await getDb(env)
		.update(gmailLinks)
		.set({ status: "syncing", updatedAt: now })
		.where(and(
			eq(gmailLinks.id, linkId),
			or(
				inArray(gmailLinks.status, ["active", "error"]),
				and(eq(gmailLinks.status, "syncing"), lt(gmailLinks.updatedAt, new Date(now.getTime() - STALE_SYNC_MS))),
			),
		))
		.returning({ id: gmailLinks.id });
	return claimed.length > 0;
}

/** Five-minute cron (worker.ts and the Node scheduler): queues an incremental sync for every link. */
export async function runScheduledGmailSync(env: CloudflareEnv, now = new Date()): Promise<void> {
	let links: { id: string }[];
	try {
		links = await getDb(env).select({ id: gmailLinks.id }).from(gmailLinks);
	} catch (error) {
		if (isMissingTableError(error)) return;
		throw error;
	}
	if (!links.length || !(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON) return;
	for (const link of links) {
		if (await claimGmailSync(env, link.id, now)) await enqueueGmailSync(env, link.id);
	}
}

export async function processGmailQueueMessage(env: CloudflareEnv, message: GmailQueueMessage): Promise<void> {
	if (message.kind === "gmail.sync") await runGmailSyncChunk(env, message.linkId);
	else await pushGmailState(env, message.mailboxId, message.messageIds);
}

type SyncContext = {
	env: CloudflareEnv;
	db: Db;
	client: GmailClient;
	link: LinkRow;
	ownerUserId: string;
	labels: Map<string, string> | null;
	folderIds: Map<string, string>;
};

async function userLabels(context: SyncContext): Promise<Map<string, string>> {
	if (!context.labels) context.labels = userLabelMap((await context.client.listLabels()).labels);
	return context.labels;
}

async function folderIdFor(context: SyncContext, name: string | null): Promise<string | null> {
	if (!name) return null;
	const cached = context.folderIds.get(name);
	if (cached) return cached;
	const where = and(eq(folders.mailboxId, context.link.mailboxId), eq(folders.name, name));
	let [folder] = await context.db.select({ id: folders.id }).from(folders).where(where).limit(1);
	if (!folder) {
		await context.db
			.insert(folders)
			.values({ id: newId("fld"), userId: context.ownerUserId, mailboxId: context.link.mailboxId, name })
			.onConflictDoNothing();
		[folder] = await context.db.select({ id: folders.id }).from(folders).where(where).limit(1);
	}
	if (folder) context.folderIds.set(name, folder.id);
	return folder?.id ?? null;
}

async function localState(context: SyncContext, labelIds: string[] | undefined): Promise<GmailLocalState> {
	const hasUserLabel = (labelIds ?? []).some((id) => id.startsWith("Label_"));
	return mapGmailLabels(labelIds, hasUserLabel ? await userLabels(context) : new Map());
}

/** Fetches and stores the messages; failures are per message and do not stop the chunk. */
async function importGmailMessages(context: SyncContext, ids: string[]): Promise<{ imported: number; errors: string[] }> {
	let imported = 0;
	const errors: string[] = [];
	for (const id of ids) {
		try {
			const [known] = await context.db
				.select({ id: messages.id })
				.from(messages)
				.where(and(eq(messages.mailboxId, context.link.mailboxId), eq(messages.gmailMessageId, id)))
				.limit(1);
			if (known) continue;
			const message = await context.client.getRawMessage(id);
			const state = await localState(context, message.labelIds);
			if (state.skip || !message.raw) continue;
			const raw = base64UrlDecode(message.raw);
			const stored = await importGmailMessage(context.env, {
				userId: context.ownerUserId,
				mailboxId: context.link.mailboxId,
				raw: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
				gmail: {
					messageId: message.id,
					threadId: message.threadId ?? null,
					direction: state.direction,
					status: state.status,
					folderId: await folderIdFor(context, state.folderName),
					read: state.read,
					starred: state.starred,
				},
			});
			if (stored) imported += 1;
		} catch (error) {
			// A message deleted in Gmail between the listing and the fetch is simply gone.
			if (isPermanentGmailError(error) && (error as { status?: number }).status === 404) continue;
			if (isPermanentGmailError(error)) throw error;
			errors.push(`${id}: ${errorText(error)}`);
		}
	}
	return { imported, errors };
}

/** Applies Gmail's current labels to the local copies. */
async function applyGmailLabels(context: SyncContext, ids: string[]): Promise<void> {
	for (const id of ids) {
		const [local] = await context.db
			.select({ id: messages.id, status: messages.status })
			.from(messages)
			.where(and(eq(messages.mailboxId, context.link.mailboxId), eq(messages.gmailMessageId, id)))
			.limit(1);
		if (!local || !(SYNCABLE_STATUSES as readonly string[]).includes(local.status)) continue;
		let labelIds: string[] | undefined;
		try {
			labelIds = (await context.client.getMessageLabels(id)).labelIds;
		} catch (error) {
			if (isPermanentGmailError(error) && (error as { status?: number }).status === 404) continue;
			throw error;
		}
		const state = await localState(context, labelIds);
		await context.db
			.update(messages)
			.set({
				status: state.status === "sent" && local.status !== "sent" ? local.status : state.status,
				read: state.read,
				starred: state.starred,
				folderId: await folderIdFor(context, state.folderName),
			})
			.where(eq(messages.id, local.id));
	}
}

/** Deleted for good in Gmail: the local copy goes to the trash, where retention removes it. */
async function trashDeleted(context: SyncContext, ids: string[]): Promise<void> {
	for (const group of chunkIds(ids, 90)) {
		await context.db
			.update(messages)
			.set({ status: "trash", folderId: null })
			.where(and(eq(messages.mailboxId, context.link.mailboxId), inArray(messages.gmailMessageId, group), inArray(messages.status, [...SYNCABLE_STATUSES])));
	}
}

type ChunkResult = { cursor: GmailSyncCursor; historyId: string | null; done: boolean; errors: string[] };

async function runInitialChunk(context: SyncContext, cursor: Extract<GmailSyncCursor, { phase: "initial" }>): Promise<ChunkResult> {
	const page = await context.client.listMessages({
		q: initialSyncQuery(),
		pageToken: cursor.pageToken,
		maxResults: GMAIL_CHUNK_SIZE,
		includeSpamTrash: true,
	});
	const result = await importGmailMessages(context, (page.messages ?? []).map((message) => message.id));
	const imported = (cursor.imported ?? 0) + result.imported;
	if (page.nextPageToken) {
		return { cursor: { ...cursor, pageToken: page.nextPageToken, imported }, historyId: context.link.historyId, done: false, errors: result.errors };
	}
	// Listing done: everything after the profile's history id at link time comes from history.
	return { cursor: { phase: "incremental" }, historyId: cursor.startHistoryId, done: false, errors: result.errors };
}

async function runIncrementalChunk(context: SyncContext, cursor: Extract<GmailSyncCursor, { phase: "incremental" }>): Promise<ChunkResult> {
	const startHistoryId = context.link.historyId;
	if (!startHistoryId) return restartFromProfile(context);
	let page;
	try {
		page = await context.client.listHistory({ startHistoryId, pageToken: cursor.pageToken, maxResults: GMAIL_HISTORY_PAGE_SIZE });
	} catch (error) {
		if (isHistoryExpiredError(error)) return restartFromProfile(context);
		throw error;
	}
	const changes = collectHistoryChanges(page.history);
	const result = await importGmailMessages(context, changes.added);
	await applyGmailLabels(context, changes.relabeled);
	await trashDeleted(context, changes.deleted);
	const next = advanceHistoryCursor(startHistoryId, page);
	return { cursor: next.cursor, historyId: next.historyId, done: next.done, errors: result.errors };
}

/** The history id expired (Gmail keeps it about a week): read the recent days again, deduplicated by Gmail id. */
async function restartFromProfile(context: SyncContext): Promise<ChunkResult> {
	const profile = await context.client.getProfile();
	return { cursor: restartCursor(profile.historyId), historyId: null, done: false, errors: [] };
}

/** Runs one bounded step of a link's sync and queues the next. Never throws: failures land on the link. */
export async function runGmailSyncChunk(env: CloudflareEnv, linkId: string): Promise<void> {
	const db = getDb(env);
	const [row] = await db
		.select({ link: gmailLinks, ownerUserId: mailboxes.userId })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.where(eq(gmailLinks.id, linkId))
		.limit(1);
	if (!row || row.link.status !== "syncing") return;
	const { link } = row;
	const now = new Date();
	let result: ChunkResult;
	try {
		const context: SyncContext = {
			env,
			db,
			client: GmailClient.fromEnv(env, link.googleEmail),
			link,
			ownerUserId: row.ownerUserId,
			labels: null,
			folderIds: new Map(),
		};
		const cursor = parseSyncCursor(link.syncCursor) ?? (link.historyId ? { phase: "incremental" as const } : null);
		result = cursor === null
			? await restartFromProfile(context)
			: cursor.phase === "initial"
				? await runInitialChunk(context, cursor)
				: await runIncrementalChunk(context, cursor);
	} catch (error) {
		await db
			.update(gmailLinks)
			.set({ status: "error", lastError: errorText(error), updatedAt: now })
			.where(and(eq(gmailLinks.id, link.id), eq(gmailLinks.status, "syncing")));
		return;
	}

	const recorded = await db
		.update(gmailLinks)
		.set({
			syncCursor: JSON.stringify(result.cursor),
			historyId: result.historyId,
			updatedAt: now,
			lastError: result.errors.length ? result.errors.slice(0, 3).join("; ").slice(0, MAX_ERROR_LENGTH) : null,
			...(result.done ? { status: "active" as const, lastSyncAt: now } : {}),
		})
		.where(and(eq(gmailLinks.id, link.id), eq(gmailLinks.status, "syncing")))
		.returning({ id: gmailLinks.id });
	if (recorded.length && !result.done) await enqueueGmailSync(env, link.id);
}

/**
 * Queues the local state of these messages for Gmail. Called after read, star, move and trash
 * actions; it never fails the action and costs one query when nothing is linked to Gmail.
 */
export async function queueGmailPush(env: CloudflareEnv, messageIds: readonly string[]): Promise<void> {
	if (!messageIds.length) return;
	try {
		const db = getDb(env);
		const byMailbox = new Map<string, string[]>();
		for (const group of chunkIds([...new Set(messageIds)], 90)) {
			const rows = await db
				.select({ id: messages.id, mailboxId: messages.mailboxId })
				.from(messages)
				.innerJoin(gmailLinks, eq(gmailLinks.mailboxId, messages.mailboxId))
				.where(and(inArray(messages.id, group), isNotNull(messages.gmailMessageId)));
			for (const row of rows) {
				if (!row.mailboxId) continue;
				byMailbox.set(row.mailboxId, [...(byMailbox.get(row.mailboxId) ?? []), row.id]);
			}
		}
		for (const [mailboxId, ids] of byMailbox) {
			for (const batch of chunkIds(ids, PUSH_BATCH)) {
				await env.OUTBOUND_QUEUE.send({ kind: "gmail.push", mailboxId, messageIds: batch } satisfies GmailQueueMessage);
			}
		}
	} catch (error) {
		if (isMissingTableError(error) || isMissingColumnError(error)) return;
		console.error("Gmail state push not queued", error);
	}
}

/** Brings each message's Gmail labels in line with its local state. Per-message failures are logged, not retried. */
export async function pushGmailState(env: CloudflareEnv, mailboxId: string, messageIds: string[]): Promise<void> {
	const db = getDb(env);
	const [link] = await db.select().from(gmailLinks).where(eq(gmailLinks.mailboxId, mailboxId)).limit(1);
	if (!link || !messageIds.length) return;
	const rows = await db
		.select({
			id: messages.id,
			gmailMessageId: messages.gmailMessageId,
			status: messages.status,
			read: messages.read,
			starred: messages.starred,
			folderName: folders.name,
		})
		.from(messages)
		.leftJoin(folders, eq(messages.folderId, folders.id))
		.where(and(eq(messages.mailboxId, mailboxId), inArray(messages.id, messageIds.slice(0, 100)), isNotNull(messages.gmailMessageId)));
	if (!rows.length) return;
	let client: GmailClient;
	try {
		client = GmailClient.fromEnv(env, link.googleEmail);
	} catch (error) {
		console.error("Gmail state push skipped", errorText(error));
		return;
	}
	let labelIdsByName: Map<string, string> | null = null;
	for (const row of rows) {
		try {
			const current = await client.getMessageLabels(row.gmailMessageId!);
			if (row.folderName && !labelIdsByName) {
				labelIdsByName = new Map(((await client.listLabels()).labels ?? []).filter((label: GmailLabel) => label.type === "user").map((label) => [label.name, label.id]));
			}
			const plan = planGmailLabelChanges(current.labelIds, row, labelIdsByName ?? new Map());
			if (isEmptyLabelPlan(plan)) continue;
			if (plan.untrash) await client.untrashMessage(row.gmailMessageId!);
			if (plan.addLabelIds.length || plan.removeLabelIds.length) {
				await client.modifyMessage(row.gmailMessageId!, { addLabelIds: plan.addLabelIds, removeLabelIds: plan.removeLabelIds });
			}
			if (plan.trash) await client.trashMessage(row.gmailMessageId!);
		} catch (error) {
			console.error("Gmail state push failed", { messageId: row.id, error: errorText(error) });
		}
	}
}
