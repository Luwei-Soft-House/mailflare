import type {
	GmailHistoryChanges,
	GmailHistoryRecord,
	GmailLabel,
	GmailLabelPlan,
	GmailLocalState,
	GmailOutboundRoute,
	GmailPushState,
	GmailSyncCursor,
	GmailSyncStep,
	GmailSyncWork,
} from "./gmail-types";

/** How far back a new link (or a sync whose history expired) reads. */
export const INITIAL_SYNC_DAYS = 30;
/** Messages fetched per queue message, so each chunk stays well inside Worker and Gmail quota limits. */
export const GMAIL_CHUNK_SIZE = 20;
/** History records read per queue message. */
export const GMAIL_HISTORY_PAGE_SIZE = 100;
/** Locally deleted ids (database only, no Gmail call) handled per queue message. */
export const GMAIL_DELETE_BATCH = 450;
/** Recoverable failures a message may have before the sync records it and moves on. */
export const GMAIL_MAX_MESSAGE_ATTEMPTS = 5;

/** Local statuses the sync may overwrite; queued, scheduled, draft and failed sends belong to the app. */
export const SYNCABLE_STATUSES = ["received", "sent", "archived", "spam", "trash"] as const;

/**
 * The recent-mail listing. `beforeSeconds` bounds it to the moment the listing started, so
 * mail that arrives meanwhile is left to history, which announces it as new.
 */
export function initialSyncQuery(beforeSeconds?: number, days = INITIAL_SYNC_DAYS): string {
	const query = `newer_than:${days}d`;
	return beforeSeconds && Number.isFinite(beforeSeconds) ? `${query} before:${Math.floor(beforeSeconds)}` : query;
}

/**
 * Gmail labels to the local model: TRASH and SPAM win, INBOX keeps a message in the inbox,
 * SENT without INBOX is outbound, anything else is archived. A user label becomes the
 * folder only when the message is out of the inbox (a local folder is exclusive, a label is not).
 */
export function mapGmailLabels(labelIds: readonly string[] | undefined, userLabels: ReadonlyMap<string, string> = new Map()): GmailLocalState {
	const labels = new Set(labelIds ?? []);
	const inbox = labels.has("INBOX");
	const sent = labels.has("SENT");
	const status: GmailLocalState["status"] = labels.has("TRASH")
		? "trash"
		: labels.has("SPAM")
			? "spam"
			: inbox
				? "received"
				: sent
					? "sent"
					: "archived";
	const folderName = status === "archived"
		? [...labels].map((id) => userLabels.get(id)).filter((name): name is string => !!name).sort((a, b) => a.localeCompare(b))[0] ?? null
		: null;
	return {
		skip: labels.has("DRAFT"),
		direction: sent && !inbox ? "outbound" : "inbound",
		status,
		read: !labels.has("UNREAD"),
		starred: labels.has("STARRED"),
		folderName,
	};
}

export function userLabelMap(labels: readonly GmailLabel[] | undefined): Map<string, string> {
	return new Map((labels ?? []).filter((label) => label.type === "user").map((label) => [label.id, label.name]));
}

/**
 * Folds a page of history into the work it implies. A message added and deleted within the
 * page is never fetched; label changes on messages added in the same page are covered by the
 * fetch, which returns their current labels.
 */
export function collectHistoryChanges(records: readonly GmailHistoryRecord[] | undefined): GmailHistoryChanges {
	const added: string[] = [];
	const addedSet = new Set<string>();
	const relabeled = new Set<string>();
	const deleted = new Set<string>();
	for (const record of records ?? []) {
		for (const { message } of record.messagesAdded ?? []) {
			if (!message?.id || addedSet.has(message.id)) continue;
			if ((message.labelIds ?? []).includes("DRAFT")) continue;
			addedSet.add(message.id);
			added.push(message.id);
			deleted.delete(message.id);
		}
		for (const change of [...(record.labelsAdded ?? []), ...(record.labelsRemoved ?? [])]) {
			if (change.message?.id) relabeled.add(change.message.id);
		}
		for (const { message } of record.messagesDeleted ?? []) {
			if (message?.id) deleted.add(message.id);
		}
	}
	return {
		added: added.filter((id) => !deleted.has(id)),
		relabeled: [...relabeled].filter((id) => !addedSet.has(id) && !deleted.has(id)),
		deleted: [...deleted].filter((id) => !addedSet.has(id)),
	};
}

/**
 * The cursor after a history page: another page keeps the start position and records the
 * token; the last page moves the start to the mailbox's current history id. Returns the
 * history id to store (unchanged until the walk finishes).
 */
export function advanceHistoryCursor(
	currentHistoryId: string,
	page: { nextPageToken?: string; historyId: string },
): { historyId: string; cursor: GmailSyncCursor; done: boolean } {
	if (page.nextPageToken) return { historyId: currentHistoryId, cursor: { phase: "incremental", pageToken: page.nextPageToken }, done: false };
	return { historyId: page.historyId || currentHistoryId, cursor: { phase: "incremental" }, done: true };
}

/** After an expired history id: list recent mail again, then continue from the profile's history id. */
export function restartCursor(profileHistoryId: string, now = Date.now()): GmailSyncCursor {
	return { phase: "initial", startHistoryId: profileHistoryId, startedAt: Math.floor(now / 1000) };
}

export function parseSyncCursor(value: string | null | undefined): GmailSyncCursor | null {
	try {
		const parsed = JSON.parse(value ?? "") as Partial<GmailSyncCursor> & GmailSyncStep;
		if (parsed.phase !== "incremental" && !(parsed.phase === "initial" && typeof parsed.startHistoryId === "string")) return null;
		// The step belongs to the queue protocol, not to the position.
		const cursor = { ...parsed };
		delete cursor.step;
		delete cursor.claimed;
		if (cursor.work && !isSyncWork(cursor.work)) delete cursor.work;
		if (cursor.phase === "initial" && "startedAt" in cursor && typeof cursor.startedAt !== "number") delete cursor.startedAt;
		return cursor as GmailSyncCursor;
	} catch {
		// An unreadable cursor restarts the sync.
	}
	return null;
}

function isSyncWork(value: unknown): value is GmailSyncWork {
	const work = value as Partial<GmailSyncWork> | null;
	return !!work && Array.isArray(work.added) && Array.isArray(work.relabeled) && Array.isArray(work.deleted);
}

/** The step token stored next to the cursor, whatever the cursor holds. */
export function parseSyncStep(value: string | null | undefined): GmailSyncStep {
	try {
		const parsed = JSON.parse(value ?? "") as GmailSyncStep | null;
		return {
			...(typeof parsed?.step === "string" ? { step: parsed.step } : {}),
			...(parsed?.claimed === true ? { claimed: true } : {}),
		};
	} catch {
		return {};
	}
}

/** The `sync_cursor` column value: the position plus the step that may run it. */
export function serializeSyncCursor(cursor: GmailSyncCursor | null, step: GmailSyncStep = {}): string {
	return JSON.stringify({
		...(cursor ?? {}),
		...(step.step ? { step: step.step } : {}),
		...(step.claimed ? { claimed: true } : {}),
	});
}

export function hasSyncWork(work: GmailSyncWork | null | undefined): work is GmailSyncWork {
	return !!work && (work.added.length > 0 || work.relabeled.length > 0 || work.deleted.length > 0);
}

/**
 * The part of the pending work one queue message handles: at most `budget` Gmail fetches
 * (new messages first, then relabels) and `deleteBudget` local deletions.
 */
export function takeSyncWorkSlice(
	work: GmailSyncWork,
	budget = GMAIL_CHUNK_SIZE,
	deleteBudget = GMAIL_DELETE_BATCH,
): { slice: GmailSyncWork; rest: GmailSyncWork } {
	const added = work.added.slice(0, budget);
	const relabeled = work.relabeled.slice(0, Math.max(budget - added.length, 0));
	const deleted = work.deleted.slice(0, deleteBudget);
	return {
		slice: { added, relabeled, deleted },
		rest: {
			added: work.added.slice(added.length),
			relabeled: work.relabeled.slice(relabeled.length),
			deleted: work.deleted.slice(deleted.length),
			...(work.attempts ? { attempts: work.attempts } : {}),
		},
	};
}

/**
 * Puts the ids that failed back at the end of the pending work, counting the attempt. An id
 * that reached `maxAttempts` is given up (returned in `abandoned`) so a message Gmail keeps
 * failing on cannot hold the cursor forever. Null when nothing is left.
 */
export function settleSyncWork(
	rest: GmailSyncWork,
	failed: { added: readonly string[]; relabeled: readonly string[] },
	maxAttempts = GMAIL_MAX_MESSAGE_ATTEMPTS,
): { work: GmailSyncWork | null; abandoned: string[] } {
	const previous = rest.attempts ?? {};
	const attempts: Record<string, number> = {};
	for (const id of [...rest.added, ...rest.relabeled]) {
		if (previous[id]) attempts[id] = previous[id];
	}
	const abandoned: string[] = [];
	const retry = (ids: readonly string[]) => ids.filter((id) => {
		const count = (previous[id] ?? 0) + 1;
		if (count >= maxAttempts) {
			abandoned.push(id);
			return false;
		}
		attempts[id] = count;
		return true;
	});
	const work: GmailSyncWork = {
		added: [...rest.added, ...retry(failed.added)],
		relabeled: [...rest.relabeled, ...retry(failed.relabeled)],
		deleted: rest.deleted,
		...(Object.keys(attempts).length ? { attempts } : {}),
	};
	return { work: hasSyncWork(work) ? work : null, abandoned };
}

/**
 * The Gmail calls that make a message match its local state. Sent and other outbound
 * statuses leave the inbox labels alone; only labels whose name matches a local folder move.
 * A local folder is exclusive while Gmail labels are not, so putting a message in a folder
 * (or archiving it out of one) also removes the other user labels: otherwise the next sync
 * would read the old label back and return the message to the previous folder.
 */
export function planGmailLabelChanges(
	currentLabelIds: readonly string[] | undefined,
	local: GmailPushState,
	labelIdsByName: ReadonlyMap<string, string> = new Map(),
): GmailLabelPlan {
	const current = new Set(currentLabelIds ?? []);
	const add = new Set<string>();
	const remove = new Set<string>();
	const want = (label: string, present: boolean) => {
		if (present && !current.has(label)) add.add(label);
		if (!present && current.has(label)) remove.add(label);
	};

	want("UNREAD", !local.read);
	want("STARRED", local.starred);

	const inTrash = current.has("TRASH");
	const plan: GmailLabelPlan = { trash: false, untrash: false, addLabelIds: [], removeLabelIds: [] };
	if (local.status === "trash") {
		plan.trash = !inTrash;
	} else {
		plan.untrash = inTrash;
		if (local.status === "spam") {
			want("SPAM", true);
			want("INBOX", false);
		} else if (local.status === "received" || local.status === "archived") {
			want("SPAM", false);
			const folderLabel = local.folderName ? labelIdsByName.get(local.folderName) : undefined;
			const otherUserLabels = (keep?: string) => {
				for (const id of labelIdsByName.values()) if (id !== keep) want(id, false);
			};
			if (folderLabel) {
				want(folderLabel, true);
				want("INBOX", false);
				otherUserLabels(folderLabel);
			} else if (local.status === "archived") {
				want("INBOX", false);
				// Archived out of every folder; a local folder Gmail has no label for leaves the labels alone.
				if (!local.folderName) otherUserLabels();
			} else if (!local.folderName) {
				want("INBOX", true);
			}
		}
	}
	plan.addLabelIds = [...add];
	plan.removeLabelIds = [...remove];
	return plan;
}

export function isEmptyLabelPlan(plan: GmailLabelPlan): boolean {
	return !plan.trash && !plan.untrash && plan.addLabelIds.length === 0 && plan.removeLabelIds.length === 0;
}

/** A mailbox linked to Google sends through Gmail; every other mailbox keeps its domain's provider. */
export function chooseOutboundRoute(link: { googleEmail: string } | null | undefined): GmailOutboundRoute {
	return link?.googleEmail ? { provider: "gmail", googleEmail: link.googleEmail } : { provider: "domain" };
}

/** Splits ids into queue-message sized groups. */
export function chunkIds<T>(ids: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < ids.length; index += size) chunks.push(ids.slice(index, index + size));
	return chunks;
}

export function normalizeGoogleEmail(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const email = value.trim().toLowerCase();
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}
