/** A date or date-time as the Calendar API writes it (`date` for all-day events). */
export type GoogleEventTime = { dateTime?: string; date?: string; timeZone?: string };

export type GoogleEventAttendee = {
	email?: string;
	self?: boolean;
	organizer?: boolean;
	resource?: boolean;
	responseStatus?: string;
	displayName?: string;
	optional?: boolean;
};

/** The fields of a Calendar API event resource the sync reads or writes. */
export type GoogleCalendarEvent = {
	id: string;
	status?: "confirmed" | "tentative" | "cancelled";
	summary?: string;
	description?: string;
	location?: string;
	start?: GoogleEventTime;
	end?: GoogleEventTime;
	recurrence?: string[];
	recurringEventId?: string;
	originalStartTime?: GoogleEventTime;
	attendees?: GoogleEventAttendee[];
	reminders?: { useDefault?: boolean; overrides?: { method?: string; minutes?: number }[] };
	updated?: string;
	iCalUID?: string;
	eventType?: string;
	extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> };
};

export type GoogleEventsPage = {
	items?: GoogleCalendarEvent[];
	nextPageToken?: string;
	nextSyncToken?: string;
	/** The calendar's own time zone, used for all-day events that carry none. */
	timeZone?: string;
};

export type CalendarRepeatFields = {
	repeat: "none" | "daily" | "weekly" | "monthly" | "weekdays";
	repeatDays: number[];
	repeatAnchorDay: number | null;
	/** Exclusive: occurrences starting at or after it do not happen (the local model's meaning). */
	repeatUntil: Date | null;
	excluded: number[];
};

/** The local columns a Google event maps to. */
export type LocalEventFields = {
	title: string;
	description: string;
	location: string;
	attendees: string[];
	startsAt: Date;
	endsAt: Date;
	timeZone: string;
	reminderMinutes: number | null;
	allDay: boolean;
};

export type GoogleCalendarLinkStatus = "syncing" | "active" | "error" | "disabled";

/** Where a link's sync resumes. Steps and claims ride along in the same JSON, as in the Gmail sync. */
export type GoogleCalendarCursor = {
	phase: "initial" | "incremental";
	pageToken?: string;
	/** Epoch ms when a full listing started: its window, and the cut-off for rows it no longer saw. */
	startedAt?: number;
	/** Failed attempts at the current page; it is retried before the cursor moves past it. */
	attempts?: number;
};

export type GoogleCalendarQueueMessage =
	/** Runs one page of a link's sync and queues the next while there is more. */
	| { kind: "gcal.sync"; linkId: string; step?: string }
	/** Sends local events to Google: `eventIds` are created or updated, `deleted` are Google ids to remove. */
	| { kind: "gcal.push"; linkId: string; eventIds: string[]; deleted: string[] };

export type GoogleCalendarLinkSummary = {
	id: string;
	googleEmail: string;
	status: GoogleCalendarLinkStatus;
	lastSyncAt: string | null;
	lastError: string | null;
};
