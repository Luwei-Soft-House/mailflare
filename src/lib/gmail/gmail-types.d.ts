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
	| { phase: "initial"; startHistoryId: string; pageToken?: string; imported?: number }
	| { phase: "incremental"; pageToken?: string };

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
	| { kind: "gmail.sync"; linkId: string }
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
