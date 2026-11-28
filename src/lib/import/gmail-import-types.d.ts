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
