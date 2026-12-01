export interface AttachmentContent {
	/** The bytes; empty while `deferred`, until the sender loads the files it attaches directly. */
	content: ArrayBuffer;
	/** Size in bytes when `content` is not loaded. */
	size?: number;
	/** Object holding the bytes when they are not in memory. */
	r2Key?: string;
	/** Stored only: the bytes stay in the bucket, so a 50 MB file never sits in Worker memory. */
	deferred?: boolean;
	storageId?: string;
	contentId?: string | null;
	disposition?: "attachment" | "inline";
	filename: string;
	type: string;
}

export interface AttachmentMetadata {
	contentId: string | null;
	disposition: "attachment" | "inline";
	filename: string;
	id: string;
	messageId: string;
	size: number;
	type: string;
}

export interface StoredAttachment extends AttachmentMetadata {
	r2Key: string;
}
