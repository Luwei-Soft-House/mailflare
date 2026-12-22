import { getGmailAccessToken, parseServiceAccount } from "./auth-utils";
import type {
	GmailHistoryPage,
	GmailLabel,
	GmailMessageList,
	GmailRawMessage,
	GoogleServiceAccount,
} from "./gmail-types";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const UPLOAD = "https://gmail.googleapis.com/upload/gmail/v1/users/me";

export class GmailApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly reason: string | null,
	) {
		super(message);
		this.name = "GmailApiError";
	}
}

/** A stale `startHistoryId` answers 404; the sync then starts over from recent mail. */
export function isHistoryExpiredError(error: unknown): boolean {
	return error instanceof GmailApiError && error.status === 404;
}

/** Errors that will not go away by retrying the same request (credentials, permissions, missing message). */
export function isPermanentGmailError(error: unknown): boolean {
	return error instanceof GmailApiError && (error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404);
}

export type GmailClientOptions = { fetch?: typeof fetch; now?: () => number };

export function getServiceAccount(env: CloudflareEnv): GoogleServiceAccount {
	return parseServiceAccount((env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON);
}

/** Where a client gets its bearer token: the service account impersonating the user, or the user's own OAuth grant. */
export type GmailTokenSource = () => Promise<string>;

/** The Gmail REST calls the connector uses, as `userEmail`. */
export class GmailClient {
	private readonly fetcher: typeof fetch;
	private readonly tokenSource: GmailTokenSource;

	constructor(
		account: GoogleServiceAccount | GmailTokenSource,
		readonly userEmail: string,
		private readonly options: GmailClientOptions = {},
	) {
		this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
		this.tokenSource = typeof account === "function" ? account : () => getGmailAccessToken(account, this.userEmail, this.options);
	}

	/** The service account with domain-wide delegation, impersonating `userEmail`. */
	static fromEnv(env: CloudflareEnv, userEmail: string, options?: GmailClientOptions): GmailClient {
		return new GmailClient(getServiceAccount(env), userEmail, options);
	}

	/** The account's own OAuth grant (src/lib/gmail/oauth.ts). */
	static withToken(tokenSource: GmailTokenSource, userEmail: string, options?: GmailClientOptions): GmailClient {
		return new GmailClient(tokenSource, userEmail, options);
	}

	private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
		const token = await this.tokenSource();
		const headers = new Headers(init.headers);
		headers.set("Authorization", `Bearer ${token}`);
		if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
		const response = await this.fetcher(url, { ...init, headers });
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } } | null;
			const reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? null;
			throw new GmailApiError(`Gmail API: ${body?.error?.message ?? `request failed (${response.status})`}`, response.status, reason);
		}
		if (response.status === 204) return undefined as T;
		return (await response.json()) as T;
	}

	getProfile(): Promise<{ emailAddress: string; historyId: string; messagesTotal?: number }> {
		return this.request(`${API}/profile`);
	}

	listLabels(): Promise<{ labels?: GmailLabel[] }> {
		return this.request(`${API}/labels`);
	}

	listMessages(input: { q?: string; pageToken?: string; maxResults: number; includeSpamTrash?: boolean }): Promise<GmailMessageList> {
		const params = new URLSearchParams({ maxResults: String(input.maxResults) });
		if (input.q) params.set("q", input.q);
		if (input.pageToken) params.set("pageToken", input.pageToken);
		if (input.includeSpamTrash) params.set("includeSpamTrash", "true");
		return this.request(`${API}/messages?${params}`);
	}

	/** The full RFC 822 message (base64url in `raw`) plus its labels. */
	getRawMessage(id: string): Promise<GmailRawMessage> {
		return this.request(`${API}/messages/${encodeURIComponent(id)}?format=raw`);
	}

	/** Only ids and labels. */
	getMessageLabels(id: string): Promise<GmailRawMessage> {
		return this.request(`${API}/messages/${encodeURIComponent(id)}?format=minimal`);
	}

	/** The Message-ID header Gmail delivered the message with. */
	async getMessageIdHeader(id: string): Promise<string | null> {
		const message = await this.request<{ payload?: { headers?: { name: string; value: string }[] } }>(
			`${API}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`,
		);
		return message.payload?.headers?.find((header) => header.name.toLowerCase() === "message-id")?.value ?? null;
	}

	listHistory(input: { startHistoryId: string; pageToken?: string; maxResults: number }): Promise<GmailHistoryPage> {
		const params = new URLSearchParams({ startHistoryId: input.startHistoryId, maxResults: String(input.maxResults) });
		for (const type of ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]) params.append("historyTypes", type);
		if (input.pageToken) params.set("pageToken", input.pageToken);
		return this.request(`${API}/history?${params}`);
	}

	modifyMessage(id: string, change: { addLabelIds: string[]; removeLabelIds: string[] }): Promise<GmailRawMessage> {
		return this.request(`${API}/messages/${encodeURIComponent(id)}/modify`, { method: "POST", body: JSON.stringify(change) });
	}

	trashMessage(id: string): Promise<GmailRawMessage> {
		return this.request(`${API}/messages/${encodeURIComponent(id)}/trash`, { method: "POST" });
	}

	untrashMessage(id: string): Promise<GmailRawMessage> {
		return this.request(`${API}/messages/${encodeURIComponent(id)}/untrash`, { method: "POST" });
	}

	/**
	 * `users.messages.send` with a multipart upload: JSON metadata (the thread to join) first,
	 * then the message as `message/rfc822`. Gmail files the copy under Sent itself.
	 */
	sendRawMessage(raw: Uint8Array, threadId?: string | null): Promise<GmailRawMessage> {
		const boundary = `mailflare-${crypto.randomUUID()}`;
		const head = new TextEncoder().encode(
			`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(threadId ? { threadId } : {})}\r\n` +
				`--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`,
		);
		const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
		const body = new Uint8Array(head.byteLength + raw.byteLength + tail.byteLength);
		body.set(head, 0);
		body.set(raw, head.byteLength);
		body.set(tail, head.byteLength + raw.byteLength);
		return this.request(`${UPLOAD}/messages/send?uploadType=multipart`, {
			method: "POST",
			headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
			body,
		});
	}
}
