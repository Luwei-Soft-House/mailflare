import { and, eq, inArray, isNotNull, lt, or } from "drizzle-orm";
import { getDb } from "@/db";
import { folders, gmailLinks, mailboxes, messages } from "@/db/schema";
import { isMissingColumnError, isMissingTableError } from "@/lib/database-errors";
import { buildNewMessageNotification } from "@/lib/email/inbound-notification";
import { dispatchWebhooks } from "@/lib/email/webhooks";
import { newId } from "@/lib/ids";
import type { ImportedGmailMessage } from "@/lib/import/gmail-import-types";
import { describeImportError, importGmailMessage } from "@/lib/import/service";
import { getMailboxNotificationUserIds, notifyUsersOfNewMessage } from "@/lib/realtime/utils";
import { GmailClient, isHistoryExpiredError, isPermanentGmailError } from "./api";
import { gmailClientForLink, isGoogleOAuthConfigured } from "./oauth";
import { base64UrlDecode } from "./auth-utils";
import type { GmailLabel, GmailLocalState, GmailQueueMessage, GmailSyncCursor, GmailSyncWork } from "./gmail-types";
import {
	GMAIL_CHUNK_SIZE,
	GMAIL_HISTORY_PAGE_SIZE,
	SYNCABLE_STATUSES,
	advanceHistoryCursor,
	chunkIds,
	collectHistoryChanges,
	hasSyncWork,
	initialSyncQuery,
	isEmptyLabelPlan,
	mapGmailLabels,
	parseSyncCursor,
	parseSyncStep,
	planGmailLabelChanges,
	restartCursor,
	serializeSyncCursor,
	settleSyncWork,
	takeSyncWorkSlice,
	userLabelMap,
} from "./sync-utils";

type LinkRow = typeof gmailLinks.$inferSelect;
type Db = ReturnType<typeof getDb>;

/** A sync chunk that has not reported back for this long is taken over by the next cron tick. */
const STALE_SYNC_MS = 15 * 60 * 1000;
/** Messages per push queue message. */
const PUSH_BATCH = 25;
const MAX_ERROR_LENGTH = 500;
/** Delay before the next step when some messages failed and wait for another attempt. */
const RETRY_DELAY_SECONDS = 60;

export function isGmailQueueMessage(payload: unknown): payload is GmailQueueMessage {
	if (typeof payload !== "object" || payload === null) return false;
	const body = payload as { kind?: unknown; linkId?: unknown; mailboxId?: unknown; messageIds?: unknown; step?: unknown };
	if (body.kind === "gmail.sync") return typeof body.linkId === "string" && (body.step === undefined || typeof body.step === "string");
	if (body.kind === "gmail.push") return typeof body.mailboxId === "string" && Array.isArray(body.messageIds);
	return false;
}

/** A fresh token for the next queued step of a link's sync. */
export function newGmailSyncStep(): string {
	return newId("gss");
}

/** Queues the step `step` of a link's sync; the cursor must already name that step. */
export async function enqueueGmailSync(env: CloudflareEnv, linkId: string, step: string, delaySeconds = 0): Promise<void> {
	const message = { kind: "gmail.sync", linkId, step } satisfies GmailQueueMessage;
	if (delaySeconds > 0) await env.OUTBOUND_QUEUE.send(message, { delaySeconds });
	else await env.OUTBOUND_QUEUE.send(message);
}

function errorText(error: unknown): string {
	return describeImportError(error).slice(0, MAX_ERROR_LENGTH);
}

/**
 * Marks a link as syncing unless a chunk is already running, so cron ticks and "sync now"
 * never start two chains. Returns the step token to queue, or null when nothing should be
 * queued. A stale chain taken over gets a new step, so a late message of the old one is ignored.
 */
export async function claimGmailSync(env: CloudflareEnv, linkId: string, now = new Date()): Promise<string | null> {
	const db = getDb(env);
	const [link] = await db
		.select({ syncCursor: gmailLinks.syncCursor, historyId: gmailLinks.historyId })
		.from(gmailLinks)
		.where(eq(gmailLinks.id, linkId))
		.limit(1);
	if (!link) return null;
	const step = newGmailSyncStep();
	const cursor = parseSyncCursor(link.syncCursor);
	const claimed = await db
		.update(gmailLinks)
		.set({ status: "syncing", syncCursor: serializeSyncCursor(cursor, { step }), updatedAt: now })
		.where(and(
			eq(gmailLinks.id, linkId),
			eq(gmailLinks.syncCursor, link.syncCursor),
			or(
				inArray(gmailLinks.status, ["active", "error"]),
				and(eq(gmailLinks.status, "syncing"), lt(gmailLinks.updatedAt, new Date(now.getTime() - STALE_SYNC_MS))),
			),
		))
		.returning({ id: gmailLinks.id });
	return claimed.length > 0 ? step : null;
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
	if (!links.length || (!(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON && !isGoogleOAuthConfigured(env))) return;
	for (const link of links) {
		const step = await claimGmailSync(env, link.id, now);
		if (step) await enqueueGmailSync(env, link.id, step);
	}
}

export async function processGmailQueueMessage(env: CloudflareEnv, message: GmailQueueMessage): Promise<void> {
	if (message.kind === "gmail.sync") await runGmailSyncChunk(env, message.linkId, message.step);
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

function isMissingGmailMessage(error: unknown): boolean {
	return isPermanentGmailError(error) && (error as { status?: number }).status === 404;
}

/** Fetches and stores one message; null when it was already here, is a draft, or is gone. */
async function importOne(context: SyncContext, id: string): Promise<ImportedGmailMessage | null> {
	const [known] = await context.db
		.select({ id: messages.id })
		.from(messages)
		.where(and(eq(messages.mailboxId, context.link.mailboxId), eq(messages.gmailMessageId, id)))
		.limit(1);
	if (known) return null;
	const message = await context.client.getRawMessage(id);
	const state = await localState(context, message.labelIds);
	if (state.skip || !message.raw) return null;
	const raw = base64UrlDecode(message.raw);
	return importGmailMessage(context.env, {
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
}

/**
 * New mail from the incremental sync gets the same realtime/push notification and
 * `message.inbound` webhook as mail delivered by the inbound pipeline. Sent copies, spam and
 * trash do not (see src/lib/email/inbound.ts). Failures are logged: the message is stored.
 */
async function announceInbound(context: SyncContext, stored: ImportedGmailMessage): Promise<void> {
	if (stored.direction !== "inbound" || stored.status === "spam" || stored.status === "trash" || stored.status === "sent") return;
	const { env, link, ownerUserId } = context;
	try {
		const userIds = await getMailboxNotificationUserIds(env, link.mailboxId, ownerUserId);
		await notifyUsersOfNewMessage(env, userIds, buildNewMessageNotification({
			messageId: stored.id,
			mailboxId: link.mailboxId,
			fromAddr: stored.fromAddr,
			contact: null,
			subject: stored.subject,
		}));
	} catch (error) {
		console.error("Gmail new-message notification failed", { messageId: stored.id, error: errorText(error) });
	}
	await dispatchWebhooks(env, ownerUserId, "message.inbound", {
		messageId: stored.id,
		from: stored.fromAddr,
		to: stored.toAddr,
		cc: stored.ccAddr ?? undefined,
		subject: stored.subject,
		threadId: stored.threadId,
	}).catch((error) => console.error("Gmail inbound webhook failed", { messageId: stored.id, error: errorText(error) }));
}

/** Applies Gmail's current labels to the local copy. */
async function applyGmailLabels(context: SyncContext, id: string): Promise<void> {
	const [local] = await context.db
		.select({ id: messages.id, status: messages.status })
		.from(messages)
		.where(and(eq(messages.mailboxId, context.link.mailboxId), eq(messages.gmailMessageId, id)))
		.limit(1);
	if (!local || !(SYNCABLE_STATUSES as readonly string[]).includes(local.status)) return;
	const labelIds = (await context.client.getMessageLabels(id)).labelIds;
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

/** Deleted for good in Gmail: the local copy goes to the trash, where retention removes it. */
async function trashDeleted(context: SyncContext, ids: string[]): Promise<void> {
	for (const group of chunkIds(ids, 90)) {
		await context.db
			.update(messages)
			.set({ status: "trash", folderId: null })
			.where(and(eq(messages.mailboxId, context.link.mailboxId), inArray(messages.gmailMessageId, group), inArray(messages.status, [...SYNCABLE_STATUSES])));
	}
}

type WorkOutcome = { work: GmailSyncWork | null; imported: number; errors: string[]; failed: number };

/**
 * Runs one bounded slice of the pending work. A message that fails for a reason that may go
 * away (rate limit, Gmail 5xx, a storage error) stays pending for a later step instead of being
 * lost when the cursor moves on; credentials and permission errors fail the whole step.
 */
async function runSyncWork(context: SyncContext, work: GmailSyncWork, options: { announce: boolean }): Promise<WorkOutcome> {
	const { slice, rest } = takeSyncWorkSlice(work);
	const failed = { added: [] as string[], relabeled: [] as string[] };
	const errors: string[] = [];
	let imported = 0;
	const attempt = async (id: string, kind: "added" | "relabeled", run: () => Promise<void>) => {
		try {
			await run();
		} catch (error) {
			// A message deleted in Gmail between the listing and the fetch is simply gone.
			if (isMissingGmailMessage(error)) return;
			if (isPermanentGmailError(error)) throw error;
			failed[kind].push(id);
			errors.push(`${id}: ${errorText(error)}`);
		}
	};
	for (const id of slice.added) {
		await attempt(id, "added", async () => {
			const stored = await importOne(context, id);
			if (!stored) return;
			imported += 1;
			if (options.announce) await announceInbound(context, stored);
		});
	}
	for (const id of slice.relabeled) await attempt(id, "relabeled", () => applyGmailLabels(context, id));
	await trashDeleted(context, slice.deleted);
	const settled = settleSyncWork(rest, failed);
	for (const id of settled.abandoned) errors.push(`${id}: skipped after repeated failures`);
	if (settled.abandoned.length) console.error("Gmail sync gave up on messages", { linkId: context.link.id, ids: settled.abandoned });
	return { work: settled.work, imported, errors, failed: failed.added.length + failed.relabeled.length - settled.abandoned.length };
}

type ChunkResult = { cursor: GmailSyncCursor; historyId: string | null; done: boolean; errors: string[]; retryLater?: boolean };

function withWork<T extends GmailSyncCursor>(cursor: T, work: GmailSyncWork | null): T {
	const next = { ...cursor };
	if (work) next.work = work;
	else delete next.work;
	return next;
}

async function runInitialChunk(context: SyncContext, cursor: Extract<GmailSyncCursor, { phase: "initial" }>): Promise<ChunkResult> {
	let next = { ...cursor };
	let work = cursor.work;
	if (!hasSyncWork(work)) {
		if (!cursor.listed) {
			const page = await context.client.listMessages({
				q: initialSyncQuery(cursor.startedAt),
				pageToken: cursor.pageToken,
				maxResults: GMAIL_CHUNK_SIZE,
				includeSpamTrash: true,
			});
			work = { added: (page.messages ?? []).map((message) => message.id), relabeled: [], deleted: [] };
			// The ids are kept in the cursor, so the listing can move on before they are stored.
			next = { ...next, pageToken: page.nextPageToken };
			if (!page.nextPageToken) {
				delete next.pageToken;
				next.listed = true;
			}
		} else {
			work = { added: [], relabeled: [], deleted: [] };
		}
	}
	// The recent-mail listing fills the mailbox with mail older than the link; nothing is announced.
	const outcome = await runSyncWork(context, work, { announce: false });
	next = withWork({ ...next, imported: (cursor.imported ?? 0) + outcome.imported }, outcome.work);
	if (!outcome.work && next.listed) {
		// Listing done: everything after the profile's history id at link time comes from history.
		return { cursor: { phase: "incremental" }, historyId: cursor.startHistoryId, done: false, errors: outcome.errors };
	}
	return { cursor: next, historyId: context.link.historyId, done: false, errors: outcome.errors, retryLater: outcome.failed > 0 };
}

async function runIncrementalChunk(context: SyncContext, cursor: Extract<GmailSyncCursor, { phase: "incremental" }>): Promise<ChunkResult> {
	const startHistoryId = context.link.historyId;
	if (!startHistoryId) return restartFromProfile(context);
	let next = { ...cursor };
	let work = cursor.work;
	if (!hasSyncWork(work)) {
		if (cursor.endHistoryId) {
			return { cursor: { phase: "incremental" }, historyId: cursor.endHistoryId, done: true, errors: [] };
		}
		let page;
		try {
			page = await context.client.listHistory({ startHistoryId, pageToken: cursor.pageToken, maxResults: GMAIL_HISTORY_PAGE_SIZE });
		} catch (error) {
			if (isHistoryExpiredError(error)) return restartFromProfile(context);
			throw error;
		}
		// `maxResults` bounds history records, not the ids inside them: the ids are queued in the
		// cursor and worked through a slice per step.
		work = { ...collectHistoryChanges(page.history), ...(cursor.work?.attempts ? { attempts: cursor.work.attempts } : {}) };
		const advance = advanceHistoryCursor(startHistoryId, page);
		next = advance.done
			? { phase: "incremental", endHistoryId: advance.historyId }
			: { phase: "incremental", pageToken: (advance.cursor as { pageToken?: string }).pageToken };
	}
	const outcome = await runSyncWork(context, work, { announce: true });
	next = withWork(next, outcome.work);
	if (!outcome.work && next.endHistoryId) {
		return { cursor: { phase: "incremental" }, historyId: next.endHistoryId, done: true, errors: outcome.errors };
	}
	return { cursor: next, historyId: startHistoryId, done: false, errors: outcome.errors, retryLater: outcome.failed > 0 };
}

/** The history id expired (Gmail keeps it about a week): read the recent days again, deduplicated by Gmail id. */
async function restartFromProfile(context: SyncContext): Promise<ChunkResult> {
	const profile = await context.client.getProfile();
	return { cursor: restartCursor(profile.historyId), historyId: null, done: false, errors: [] };
}

/**
 * Runs one bounded step of a link's sync and queues the next. Never throws: failures land on
 * the link. `step` is the token the message was queued with: the queue delivers at least
 * once, so the step first claims the cursor with a conditional update and a redelivered or
 * stale message (another step, or a cursor already claimed) changes nothing.
 */
export async function runGmailSyncChunk(env: CloudflareEnv, linkId: string, step?: string): Promise<void> {
	const db = getDb(env);
	const [row] = await db
		.select({ link: gmailLinks, ownerUserId: mailboxes.userId })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.where(eq(gmailLinks.id, linkId))
		.limit(1);
	if (!row || row.link.status !== "syncing") return;
	const { link } = row;
	const current = parseSyncStep(link.syncCursor);
	// A message queued before steps existed carries none; it may only start a cursor without one.
	if (current.claimed || (current.step ?? null) !== (step ?? null)) return;
	const cursor = parseSyncCursor(link.syncCursor);
	const claimedCursor = serializeSyncCursor(cursor, { step: current.step, claimed: true });
	const now = new Date();
	const claimed = await db
		.update(gmailLinks)
		.set({ syncCursor: claimedCursor, updatedAt: now })
		.where(and(eq(gmailLinks.id, link.id), eq(gmailLinks.status, "syncing"), eq(gmailLinks.syncCursor, link.syncCursor)))
		.returning({ id: gmailLinks.id });
	if (!claimed.length) return;
	const ours = and(eq(gmailLinks.id, link.id), eq(gmailLinks.status, "syncing"), eq(gmailLinks.syncCursor, claimedCursor));

	let result: ChunkResult;
	try {
		const context: SyncContext = {
			env,
			db,
			client: await gmailClientForLink(env, link),
			link,
			ownerUserId: row.ownerUserId,
			labels: null,
			folderIds: new Map(),
		};
		const position = cursor ?? (link.historyId ? { phase: "incremental" as const } : null);
		result = position === null
			? await restartFromProfile(context)
			: position.phase === "initial"
				? await runInitialChunk(context, position)
				: await runIncrementalChunk(context, position);
	} catch (error) {
		// The step is released and the position kept, so the next run resumes where this one started.
		await db
			.update(gmailLinks)
			.set({ status: "error", lastError: errorText(error), syncCursor: serializeSyncCursor(cursor), updatedAt: new Date() })
			.where(ours);
		return;
	}

	const nextStep = result.done ? undefined : newGmailSyncStep();
	const finished = new Date();
	const recorded = await db
		.update(gmailLinks)
		.set({
			syncCursor: serializeSyncCursor(result.cursor, { step: nextStep }),
			historyId: result.historyId,
			updatedAt: finished,
			lastError: result.errors.length ? result.errors.slice(0, 3).join("; ").slice(0, MAX_ERROR_LENGTH) : null,
			...(result.done ? { status: "active" as const, lastSyncAt: finished } : {}),
		})
		.where(ours)
		.returning({ id: gmailLinks.id });
	if (recorded.length && nextStep) await enqueueGmailSync(env, link.id, nextStep, result.retryLater ? RETRY_DELAY_SECONDS : 0);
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
		client = await gmailClientForLink(env, link);
	} catch (error) {
		console.error("Gmail state push skipped", errorText(error));
		return;
	}
	let labelIdsByName: Map<string, string> | null = null;
	for (const row of rows) {
		try {
			const current = await client.getMessageLabels(row.gmailMessageId!);
			// The user labels are needed to file the message under its folder's label, or to take
			// it out of every folder label when it was archived locally.
			const needsUserLabels = !!row.folderName || (row.status === "archived" && (current.labelIds ?? []).some((id) => id.startsWith("Label_")));
			if (needsUserLabels && !labelIdsByName) {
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
