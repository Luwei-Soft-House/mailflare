/** The fields of a Google service account JSON key the token exchange needs. */
export type GoogleServiceAccount = {
	clientEmail: string;
	privateKey: string;
	privateKeyId: string | null;
	tokenUri: string;
};

export type GmailLinkStatus = "syncing" | "active" | "error";

/**
 * Where the sync resumes. `initial` lists the last days of mail page by page; `incremental`
 * walks `users.history.list` from the link's `history_id`, keeping the page it stopped at.
 */
export type GmailSyncCursor =
	| {
		phase: "initial";
		startHistoryId: string;
		/** Epoch seconds when the profile's history id was read; the listing stops there. */
		startedAt?: number;
		/** Next page of the listing to read. */
		pageToken?: string;
		imported?: number;
		/** The last page has been read; once `work` is empty the sync moves to history. */
		listed?: boolean;
		work?: GmailSyncWork;
	}
	| {
		phase: "incremental";
		/** Next history page to read. */
		pageToken?: string;
		/** Set when the page in `work` was the last one: the history id to store once it is done. */
		endHistoryId?: string;
		work?: GmailSyncWork;
	};

/**
 * Ids read from a listing or history page and not processed yet. Each queue message takes a
 * bounded slice, so a page with thousands of ids (a bulk relabel in Gmail) spreads over many
 * invocations. `attempts` counts recoverable failures per id; after a few the id is dropped.
 */
export type GmailSyncWork = {
	added: string[];
	relabeled: string[];
	deleted: string[];
	attempts?: Record<string, number>;
};

/**
 * Identifies the one queued step allowed to run the cursor. The queue delivers at least once,
 * so a step first claims the cursor (`claimed`) with a conditional update; a redelivered or
 * duplicated message then finds another step or a claimed cursor and does nothing.
 */
export type GmailSyncStep = { step?: string; claimed?: boolean };

/** What the admin panel and the API see. */
export type GmailLinkSummary = {
	id: string;
	mailboxId: string;
	googleEmail: string;
	status: GmailLinkStatus;
	phase: GmailSyncCursor["phase"];
	lastSyncAt: string | null;
	lastError: string | null;
	createdAt: string;
};

export type GmailQueueMessage =
	/** Runs one chunk of a link's sync and queues the next one while there is more. */
	| { kind: "gmail.sync"; linkId: string; step?: string }
	/** Pushes the local read, star and folder state of these messages back to Gmail. */
	| { kind: "gmail.push"; mailboxId: string; messageIds: string[] };

export type GmailLabel = { id: string; name: string; type: "system" | "user" };

export type GmailMessageRef = { id: string; threadId?: string };

export type GmailMessageList = { messages?: GmailMessageRef[]; nextPageToken?: string; resultSizeEstimate?: number };

export type GmailRawMessage = {
	id: string;
	threadId: string;
	labelIds?: string[];
	raw?: string;
	historyId?: string;
	internalDate?: string;
};

export type GmailHistoryMessage = { id: string; threadId?: string; labelIds?: string[] };

export type GmailHistoryRecord = {
	id: string;
	messagesAdded?: { message: GmailHistoryMessage }[];
	messagesDeleted?: { message: GmailHistoryMessage }[];
	labelsAdded?: { message: GmailHistoryMessage; labelIds: string[] }[];
	labelsRemoved?: { message: GmailHistoryMessage; labelIds: string[] }[];
};

export type GmailHistoryPage = { history?: GmailHistoryRecord[]; nextPageToken?: string; historyId: string };

/** The local placement a set of Gmail labels describes. */
export type GmailLocalState = {
	/** Drafts are not mirrored. */
	skip: boolean;
	direction: "inbound" | "outbound";
	status: "received" | "sent" | "archived" | "spam" | "trash";
	read: boolean;
	starred: boolean;
	/** Name of the user label that becomes the local folder; null keeps the message out of folders. */
	folderName: string | null;
};

/** What a page of history asks the sync to do. */
export type GmailHistoryChanges = {
	/** New messages to fetch and store, oldest first. */
	added: string[];
	/** Messages whose labels changed; their current labels are fetched. */
	relabeled: string[];
	/** Messages deleted for good in Gmail. */
	deleted: string[];
};

/** The calls that bring a Gmail message in line with the local state. */
export type GmailLabelPlan = {
	trash: boolean;
	untrash: boolean;
	addLabelIds: string[];
	removeLabelIds: string[];
};

/** The part of a local message the push needs. */
export type GmailPushState = {
	status: string;
	read: boolean;
	starred: boolean;
	/** Name of the local folder, when the message is in one. */
	folderName: string | null;
};

export type GmailOutboundRoute = { provider: "gmail"; googleEmail: string } | { provider: "domain" };
