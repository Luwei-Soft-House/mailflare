import { CALENDAR_SCOPE, getGmailAccessToken, parseServiceAccount } from "@/lib/gmail/auth-utils";
import type { GoogleServiceAccount } from "@/lib/gmail/gmail-types";
import type { GoogleCalendarEvent, GoogleEventsPage } from "./google-calendar-types";

const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

export class GoogleCalendarApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly reason: string | null,
	) {
		super(message);
		this.name = "GoogleCalendarApiError";
	}
}

/** A sync token Google no longer honours (410): the sync starts over with a full listing. */
export function isSyncTokenExpired(error: unknown): boolean {
	return error instanceof GoogleCalendarApiError && error.status === 410;
}

/** The event is gone (deleted, or never existed in this calendar). */
export function isMissingEvent(error: unknown): boolean {
	return error instanceof GoogleCalendarApiError && (error.status === 404 || error.status === 410);
}

/** Retrying the same request will not help: bad request, credentials, permission. */
export function isPermanentCalendarError(error: unknown): boolean {
	return error instanceof GoogleCalendarApiError && [400, 401, 403, 404, 410].includes(error.status) && error.reason !== "rateLimitExceeded" && error.reason !== "userRateLimitExceeded";
}

export type GoogleCalendarClientOptions = { fetch?: typeof fetch; now?: () => number };

/** The primary calendar of `userEmail`, through the delegated service account. */
export class GoogleCalendarClient {
	private readonly fetcher: typeof fetch;

	constructor(
		private readonly account: GoogleServiceAccount,
		readonly userEmail: string,
		private readonly options: GoogleCalendarClientOptions = {},
	) {
		this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
	}

	static fromEnv(env: CloudflareEnv, userEmail: string, options?: GoogleCalendarClientOptions): GoogleCalendarClient {
		return new GoogleCalendarClient(parseServiceAccount((env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON), userEmail, options);
	}

	private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
		const token = await getGmailAccessToken(this.account, this.userEmail, { ...this.options, scope: CALENDAR_SCOPE });
		const headers = new Headers(init.headers);
		headers.set("Authorization", `Bearer ${token}`);
		if (typeof init.body === "string") headers.set("Content-Type", "application/json");
		const response = await this.fetcher(url, { ...init, headers });
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } } | null;
			const reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? null;
			throw new GoogleCalendarApiError(`Google Calendar API: ${body?.error?.message ?? `request failed (${response.status})`}`, response.status, reason);
		}
		if (response.status === 204) return undefined as T;
		const text = await response.text();
		return (text ? JSON.parse(text) : undefined) as T;
	}

	/** A page of the primary calendar: a full listing from `timeMin`, or the changes since `syncToken`. */
	listEvents(input: { syncToken?: string; timeMin?: Date; pageToken?: string; maxResults: number }): Promise<GoogleEventsPage> {
		const params = new URLSearchParams({ maxResults: String(input.maxResults), singleEvents: "false" });
		if (input.syncToken) params.set("syncToken", input.syncToken);
		else {
			params.set("showDeleted", "false");
			if (input.timeMin) params.set("timeMin", input.timeMin.toISOString());
		}
		if (input.pageToken) params.set("pageToken", input.pageToken);
		return this.request(`${API}?${params}`);
	}

	/** The event this side created for a local row, found by the id written into its private properties. */
	async findByLocalId(localId: string): Promise<GoogleCalendarEvent | null> {
		const params = new URLSearchParams({ privateExtendedProperty: `mailflareId=${localId}`, maxResults: "1", showDeleted: "false", singleEvents: "false" });
		const page = await this.request<GoogleEventsPage>(`${API}?${params}`);
		return page.items?.[0] ?? null;
	}

	getEvent(id: string): Promise<GoogleCalendarEvent> {
		return this.request(`${API}/${encodeURIComponent(id)}`);
	}

	/** Occurrences of a series in a window, for rules the local model cannot express. */
	listInstances(id: string, input: { timeMin: Date; timeMax: Date; maxResults: number; pageToken?: string }): Promise<GoogleEventsPage> {
		const params = new URLSearchParams({ timeMin: input.timeMin.toISOString(), timeMax: input.timeMax.toISOString(), maxResults: String(input.maxResults), showDeleted: "false" });
		if (input.pageToken) params.set("pageToken", input.pageToken);
		return this.request(`${API}/${encodeURIComponent(id)}/instances?${params}`);
	}

	/** Writes never email guests: the calendar records them, as local events do. */
	insertEvent(body: Partial<GoogleCalendarEvent>): Promise<GoogleCalendarEvent> {
		return this.request(`${API}?sendUpdates=none`, { method: "POST", body: JSON.stringify(body) });
	}

	patchEvent(id: string, body: Partial<GoogleCalendarEvent>): Promise<GoogleCalendarEvent> {
		return this.request(`${API}/${encodeURIComponent(id)}?sendUpdates=none`, { method: "PATCH", body: JSON.stringify(body) });
	}

	deleteEvent(id: string): Promise<void> {
		return this.request(`${API}/${encodeURIComponent(id)}?sendUpdates=none`, { method: "DELETE" });
	}
}
