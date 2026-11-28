/** Where a message read from Gmail lands, worked out from its labels (src/lib/gmail/sync-utils.ts). */
export type GmailImportPlacement = {
	messageId: string;
	threadId: string | null;
	direction: "inbound" | "outbound";
	status: string;
	folderId: string | null;
	read: boolean;
	starred: boolean;
};

/** A message the Gmail sync stored for the first time: what notifications and webhooks need. */
export type ImportedGmailMessage = {
	id: string;
	direction: "inbound" | "outbound";
	status: string;
	fromAddr: string;
	toAddr: string;
	ccAddr: string | null;
	subject: string | null;
	threadId: string | null;
};
