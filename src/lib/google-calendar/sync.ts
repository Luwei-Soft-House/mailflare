/**
 * Two-way sync between a user's personal calendar and the primary calendar of their Google
 * Workspace account. Same model as the Gmail connector: one row per link, a cursor in JSON,
 * bounded steps on OUTBOUND_QUEUE claimed with a conditional update, and the five-minute cron.
 *
 * Google to here: a full listing from 90 days back, then `events.list` with the sync token.
 * Here to Google: every local write queues a `gcal.push` with the touched rows.
 * Concurrent edits: whichever side changed last wins, by Google's `updated` time against the
 * row's `updated_at`; a row changed here after Google's version is left for its push.
 */
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { getDb } from "@/db";
import { calendarEvents, gmailLinks, googleCalendarLinks, mailboxes, users } from "@/db/schema";
import { inviteEventId } from "@/lib/calendar/invite-store";
import { normalizeCalendarColor } from "@/lib/calendar/colors";
import { parseExcludedOccurrences } from "@/lib/calendar/recurrence";
import { isMissingColumnError, isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { normalizeTimeZone } from "@/lib/time/utils";
import { listGoogleOAuthLinkIds } from "@/lib/gmail/oauth";
import { GoogleCalendarClient, isMissingEvent, isPermanentCalendarError, isSyncTokenExpired } from "./api";
import type { GoogleCalendarCursor, GoogleCalendarEvent, GoogleCalendarLinkSummary, GoogleCalendarQueueMessage, LocalEventFields } from "./google-calendar-types";
import { googleEventToLocal, localEventToGoogle, parseGoogleRecurrence, parseGoogleTime } from "./mapping-utils";

type LinkRow = typeof googleCalendarLinks.$inferSelect;
type EventRow = typeof calendarEvents.$inferSelect;
type Db = ReturnType<typeof getDb>;

/** Items per step: each one costs a few database queries, and a Worker invocation has a subrequest budget. */
const PAGE_SIZE = 50;
const INITIAL_PAST_DAYS = 90;
/** Occurrences kept for a series whose rule has no local equivalent. */
const INSTANCE_PAST_DAYS = 90;
const INSTANCE_FUTURE_DAYS = 365;
const MAX_INSTANCES = 250;
const MAX_INSTANCE_PAGES = 5;
/** A page that keeps failing is passed over after this many attempts, its errors recorded. */
const MAX_PAGE_ATTEMPTS = 5;
const RETRY_DELAY_SECONDS = 60;
const STALE_SYNC_MS = 15 * 60 * 1000;
const PUSH_BATCH = 20;
const MAX_ERROR_LENGTH = 500;
const DAY_MS = 86_400_000;

function hasServiceAccount(env: CloudflareEnv): boolean {
	return !!(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
}

function errorText(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_LENGTH);
}

export function isGoogleCalendarQueueMessage(payload: unknown): payload is GoogleCalendarQueueMessage {
	if (typeof payload !== "object" || payload === null) return false;
	const body = payload as Record<string, unknown>;
	if (body.kind === "gcal.sync") return typeof body.linkId === "string" && (body.step === undefined || typeof body.step === "string");
	if (body.kind === "gcal.push") return typeof body.linkId === "string" && Array.isArray(body.eventIds) && Array.isArray(body.deleted);
	return false;
}

type CursorState = { cursor: GoogleCalendarCursor; step?: string; claimed?: boolean };

export function parseCalendarCursor(value: string | null | undefined): CursorState {
	try {
		const parsed = JSON.parse(value ?? "") as Partial<GoogleCalendarCursor> & { step?: unknown; claimed?: unknown };
		const cursor: GoogleCalendarCursor = { phase: parsed.phase === "incremental" ? "incremental" : "initial" };
		if (typeof parsed.pageToken === "string" && parsed.pageToken) cursor.pageToken = parsed.pageToken;
		if (typeof parsed.startedAt === "number" && Number.isFinite(parsed.startedAt)) cursor.startedAt = parsed.startedAt;
		if (typeof parsed.attempts === "number" && parsed.attempts > 0) cursor.attempts = parsed.attempts;
		return { cursor, step: typeof parsed.step === "string" ? parsed.step : undefined, claimed: parsed.claimed === true };
	} catch {
		return { cursor: { phase: "initial" } };
	}
}

export function serializeCalendarCursor(cursor: GoogleCalendarCursor, extra: { step?: string; claimed?: boolean } = {}): string {
	return JSON.stringify({ ...cursor, ...(extra.step ? { step: extra.step } : {}), ...(extra.claimed ? { claimed: true } : {}) });
}

function newStep(): string {
	return newId("gcs");
}

export async function enqueueGoogleCalendarSync(env: CloudflareEnv, linkId: string, step: string, delaySeconds = 0): Promise<void> {
	const message = { kind: "gcal.sync", linkId, step } satisfies GoogleCalendarQueueMessage;
	if (delaySeconds > 0) await env.OUTBOUND_QUEUE.send(message, { delaySeconds });
	else await env.OUTBOUND_QUEUE.send(message);
}

export function toGoogleCalendarLinkSummary(link: LinkRow): GoogleCalendarLinkSummary {
	return {
		id: link.id,
		googleEmail: link.googleEmail,
		status: link.status,
		lastSyncAt: link.lastSyncAt ? link.lastSyncAt.toISOString() : null,
		lastError: link.lastError,
	};
}

export async function getGoogleCalendarLink(env: CloudflareEnv, userId: string): Promise<LinkRow | null> {
	try {
		const [link] = await getDb(env).select().from(googleCalendarLinks).where(eq(googleCalendarLinks.userId, userId)).limit(1);
		return link ?? null;
	} catch (error) {
		if (isMissingTableError(error)) return null;
		throw error;
	}
}

/**
 * Starts a link for every owner of a personal mailbox linked to Gmail who has none yet: the
 * calendar follows the Google account of the person's own mailbox. A link the user turned off
 * stays off (its row is kept as `disabled`). Returns the links created.
 */
export async function ensureGoogleCalendarLinks(env: CloudflareEnv, onlyUserId?: string): Promise<string[]> {
	if (!hasServiceAccount(env)) return [];
	const db = getDb(env);
	const linked = await db
		.select({ linkId: gmailLinks.id, userId: mailboxes.userId, googleEmail: gmailLinks.googleEmail, createdAt: gmailLinks.createdAt })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.where(onlyUserId ? and(eq(mailboxes.type, "personal"), eq(mailboxes.userId, onlyUserId)) : eq(mailboxes.type, "personal"))
		.orderBy(gmailLinks.createdAt);
	// The calendar is read through the service account; an account connected by the person's own
	// Google sign-in granted Gmail only, so it never starts a calendar link.
	const oauthLinks = linked.length ? await listGoogleOAuthLinkIds(env) : new Set<string>();
	const candidates = linked.filter((candidate) => !oauthLinks.has(candidate.linkId));
	if (!candidates.length) return [];
	// Each person's calendar follows the first of their personal mailboxes linked to Google.
	const preferred = new Map<string, string>();
	for (const candidate of candidates) if (!preferred.has(candidate.userId)) preferred.set(candidate.userId, candidate.googleEmail.toLowerCase());
	const existing = await db.select({ id: googleCalendarLinks.id, userId: googleCalendarLinks.userId, googleEmail: googleCalendarLinks.googleEmail, status: googleCalendarLinks.status }).from(googleCalendarLinks);
	const byUser = new Map(existing.map((row) => [row.userId, row]));
	const takenEmails = new Map(existing.map((row) => [row.googleEmail.toLowerCase(), row.userId]));
	const created: string[] = [];
	for (const [userId, email] of preferred) {
		const current = byUser.get(userId);
		if (current && current.googleEmail.toLowerCase() === email) continue;
		const owner = takenEmails.get(email);
		if (owner && owner !== userId) continue;
		const id = newId("gcl");
		const step = newStep();
		const now = new Date();
		// The mailbox was relinked to another Google account: the calendar moves with it. A new link
		// id leaves the old account's events here, no longer mirrored, instead of pushing them across.
		const disabled = current?.status === "disabled";
		if (current) {
			await db.delete(googleCalendarLinks).where(eq(googleCalendarLinks.id, current.id));
			takenEmails.delete(current.googleEmail.toLowerCase());
		}
		const inserted = await db
			.insert(googleCalendarLinks)
			.values({ id, userId, googleEmail: email, status: disabled ? "disabled" : "syncing", syncCursor: serializeCalendarCursor({ phase: "initial" }, disabled ? {} : { step }), createdAt: now, updatedAt: now })
			.onConflictDoNothing()
			.returning({ id: googleCalendarLinks.id });
		if (!inserted.length) continue;
		takenEmails.set(email, userId);
		if (!disabled) await enqueueGoogleCalendarSync(env, id, step);
		created.push(id);
	}
	return created;
}

/** Marks a link as syncing unless a step is already running; returns the step token to queue. */
export async function claimGoogleCalendarSync(env: CloudflareEnv, linkId: string, now = new Date()): Promise<string | null> {
	const db = getDb(env);
	const [link] = await db.select({ syncCursor: googleCalendarLinks.syncCursor }).from(googleCalendarLinks).where(eq(googleCalendarLinks.id, linkId)).limit(1);
	if (!link) return null;
	const step = newStep();
	const { cursor } = parseCalendarCursor(link.syncCursor);
	const claimed = await db
		.update(googleCalendarLinks)
		.set({ status: "syncing", syncCursor: serializeCalendarCursor(cursor, { step }), updatedAt: now })
		.where(and(
			eq(googleCalendarLinks.id, linkId),
			eq(googleCalendarLinks.syncCursor, link.syncCursor),
			or(
				inArray(googleCalendarLinks.status, ["active", "error"]),
				and(eq(googleCalendarLinks.status, "syncing"), lt(googleCalendarLinks.updatedAt, new Date(now.getTime() - STALE_SYNC_MS))),
			),
		))
		.returning({ id: googleCalendarLinks.id });
	return claimed.length ? step : null;
}

/** Five-minute cron: creates missing links, then queues a step for every link that is on. */
export async function runScheduledGoogleCalendarSync(env: CloudflareEnv, now = new Date()): Promise<void> {
	if (!hasServiceAccount(env)) return;
	let links: { id: string }[];
	try {
		await ensureGoogleCalendarLinks(env);
		links = await getDb(env).select({ id: googleCalendarLinks.id }).from(googleCalendarLinks).where(ne(googleCalendarLinks.status, "disabled"));
	} catch (error) {
		if (isMissingTableError(error) || isMissingColumnError(error)) return;
		throw error;
	}
	for (const link of links) {
		const step = await claimGoogleCalendarSync(env, link.id, now);
		if (step) await enqueueGoogleCalendarSync(env, link.id, step);
	}
}

export async function processGoogleCalendarQueueMessage(env: CloudflareEnv, message: GoogleCalendarQueueMessage): Promise<void> {
	if (message.kind === "gcal.sync") await runGoogleCalendarSyncChunk(env, message.linkId, message.step);
	else await pushGoogleCalendarEvents(env, message);
}

type SyncContext = { env: CloudflareEnv; db: Db; client: GoogleCalendarClient; link: LinkRow; now: Date };
type ChunkResult = { cursor: GoogleCalendarCursor; syncToken: string | null; done: boolean; errors: string[]; pushLocal?: boolean; retryLater?: boolean };

export async function runGoogleCalendarSyncChunk(env: CloudflareEnv, linkId: string, step?: string): Promise<void> {
	const db = getDb(env);
	const [link] = await db.select().from(googleCalendarLinks).where(eq(googleCalendarLinks.id, linkId)).limit(1);
	if (!link || link.status !== "syncing") return;
	const state = parseCalendarCursor(link.syncCursor);
	if (state.claimed || (state.step ?? null) !== (step ?? null)) return;
	const claimedCursor = serializeCalendarCursor(state.cursor, { step: state.step, claimed: true });
	const claimed = await db
		.update(googleCalendarLinks)
		.set({ syncCursor: claimedCursor, updatedAt: new Date() })
		.where(and(eq(googleCalendarLinks.id, link.id), eq(googleCalendarLinks.status, "syncing"), eq(googleCalendarLinks.syncCursor, link.syncCursor)))
		.returning({ id: googleCalendarLinks.id });
	if (!claimed.length) return;
	const ours = and(eq(googleCalendarLinks.id, link.id), eq(googleCalendarLinks.status, "syncing"), eq(googleCalendarLinks.syncCursor, claimedCursor));

	let result: ChunkResult;
	try {
		const context: SyncContext = { env, db, client: GoogleCalendarClient.fromEnv(env, link.googleEmail), link, now: new Date() };
		result = await runPage(context, state.cursor);
	} catch (error) {
		await db
			.update(googleCalendarLinks)
			.set({ status: "error", lastError: errorText(error), syncCursor: serializeCalendarCursor(state.cursor), updatedAt: new Date() })
			.where(ours);
		return;
	}

	const nextStep = result.done ? undefined : newStep();
	const finished = new Date();
	const recorded = await db
		.update(googleCalendarLinks)
		.set({
			syncCursor: serializeCalendarCursor(result.cursor, { step: nextStep }),
			syncToken: result.syncToken,
			updatedAt: finished,
			lastError: result.errors.length ? result.errors.slice(0, 3).join("; ").slice(0, MAX_ERROR_LENGTH) : null,
			...(result.done ? { status: "active" as const, lastSyncAt: finished } : {}),
		})
		.where(ours)
		.returning({ id: googleCalendarLinks.id });
	if (!recorded.length) return;
	if (nextStep) await enqueueGoogleCalendarSync(env, link.id, nextStep, result.retryLater ? RETRY_DELAY_SECONDS : 0);
	// After the first full listing, the events that only existed here go to Google.
	if (result.pushLocal) await pushLocalOnlyEvents(env, link);
}

async function runPage(context: SyncContext, cursor: GoogleCalendarCursor): Promise<ChunkResult> {
	const { client, link, db } = context;
	if (cursor.phase === "incremental" && !link.syncToken) return { cursor: { phase: "initial" }, syncToken: null, done: false, errors: [] };
	// A full listing keeps one window across its pages.
	const startedAt = cursor.phase === "initial" ? cursor.startedAt ?? context.now.getTime() : undefined;
	const timeMin = startedAt !== undefined ? new Date(startedAt - INITIAL_PAST_DAYS * DAY_MS) : null;
	let page;
	try {
		page = timeMin
			? await client.listEvents({ timeMin, pageToken: cursor.pageToken, maxResults: PAGE_SIZE })
			: await client.listEvents({ syncToken: link.syncToken!, pageToken: cursor.pageToken, maxResults: PAGE_SIZE });
	} catch (error) {
		// Google dropped the token: list everything again; rows are matched by Google id, so nothing duplicates,
		// and rows the listing no longer sees are removed when it ends.
		if (isSyncTokenExpired(error)) return { cursor: { phase: "initial" }, syncToken: null, done: false, errors: [] };
		throw error;
	}
	const [owner] = await db.select({ timeZone: users.timeZone }).from(users).where(eq(users.id, link.userId)).limit(1);
	const zone = normalizeTimeZone(page.timeZone || owner?.timeZone);
	const errors: string[] = [];
	let transient = false;
	for (const event of page.items ?? []) {
		try {
			await applyGoogleEvent(context, event, zone);
		} catch (error) {
			errors.push(`${event.id}: ${errorText(error)}`);
			if (!isPermanentCalendarError(error)) transient = true;
		}
	}
	const attempts = (cursor.attempts ?? 0) + 1;
	// The page is applied again (idempotently) before the cursor moves, so a change is not lost to a passing failure.
	if (transient && attempts < MAX_PAGE_ATTEMPTS) {
		return { cursor: { ...cursor, ...(startedAt !== undefined ? { startedAt } : {}), attempts }, syncToken: link.syncToken, done: false, errors, retryLater: true };
	}
	if (page.nextPageToken) {
		return { cursor: { phase: cursor.phase, pageToken: page.nextPageToken, ...(startedAt !== undefined ? { startedAt } : {}) }, syncToken: link.syncToken, done: false, errors };
	}
	if (timeMin && startedAt !== undefined) await removeUnseenRows(context, new Date(startedAt), timeMin);
	return { cursor: { phase: "incremental" }, syncToken: page.nextSyncToken ?? link.syncToken, done: true, errors, pushLocal: cursor.phase === "initial" };
}

/**
 * After a full listing: rows of this link it did not see are gone from Google (deleted while the
 * sync token was unusable, or while the link was off). Rows outside the listing's window, and rows
 * changed here since, are kept.
 */
async function removeUnseenRows(context: SyncContext, startedAt: Date, timeMin: Date): Promise<void> {
	const candidates = await context.db
		.select()
		.from(calendarEvents)
		.where(and(
			ownRows(context),
			isNotNull(calendarEvents.googleEventId),
			or(isNull(calendarEvents.googleSyncedAt), lt(calendarEvents.googleSyncedAt, startedAt)),
			or(
				gte(calendarEvents.endsAt, timeMin),
				and(ne(calendarEvents.repeat, "none"), or(isNull(calendarEvents.repeatUntil), gte(calendarEvents.repeatUntil, timeMin))),
			),
		));
	const gone = candidates.filter((row) => !isUnpushed(row)).map((row) => row.id);
	if (gone.length) await context.db.delete(calendarEvents).where(inArray(calendarEvents.id, gone));
}

/** Changed here since the version Google last confirmed: a push is pending for it. */
function isUnpushed(row: EventRow): boolean {
	return !row.googleUpdatedAt || row.updatedAt.getTime() !== row.googleUpdatedAt.getTime();
}

/** Rows store whole seconds; Google's times carry milliseconds. Compare on the same footing. */
function toSeconds(value: Date): number {
	return Math.floor(value.getTime() / 1000) * 1000;
}

/** A local edit not yet pushed that is at least as recent as Google's version wins over it. */
function localWins(row: EventRow, googleUpdated: Date): boolean {
	return isUnpushed(row) && row.updatedAt.getTime() >= toSeconds(googleUpdated);
}

function ownRows(context: SyncContext) {
	return and(eq(calendarEvents.userId, context.link.userId), eq(calendarEvents.googleLinkId, context.link.id));
}

async function findByGoogleId(context: SyncContext, googleEventId: string): Promise<EventRow | null> {
	const [row] = await context.db.select().from(calendarEvents).where(and(ownRows(context), eq(calendarEvents.googleEventId, googleEventId))).limit(1);
	return row ?? null;
}

/** The local row for a Google event: by Google id, by the id this side wrote into it, or by an invitation's UID. */
async function findLocalRow(context: SyncContext, event: GoogleCalendarEvent): Promise<EventRow | null> {
	const byGoogle = await findByGoogleId(context, event.id);
	if (byGoogle || event.recurringEventId) return byGoogle;
	// An occurrence carries its series' properties and UID, so those lookups are for whole events only.
	const ids = [event.extendedProperties?.private?.mailflareId, event.iCalUID ? await inviteEventId(context.link.userId, event.iCalUID) : null]
		.filter((id): id is string => !!id);
	for (const id of ids) {
		const [row] = await context.db.select().from(calendarEvents).where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, context.link.userId))).limit(1);
		if (row) return row;
	}
	return null;
}

async function excludeOnSeries(context: SyncContext, seriesGoogleId: string, original: Date): Promise<void> {
	const series = await findByGoogleId(context, seriesGoogleId);
	if (!series || series.repeat === "none") return;
	const excluded = parseExcludedOccurrences(series.excludedOccurrences);
	if (excluded.includes(original.getTime())) return;
	await context.db
		.update(calendarEvents)
		.set({ excludedOccurrences: JSON.stringify([...excluded, original.getTime()].sort((a, b) => a - b)) })
		.where(eq(calendarEvents.id, series.id));
}

type RowExtra = {
	repeat?: EventRow["repeat"];
	repeatDays?: number[];
	repeatAnchorDay?: number | null;
	repeatUntil?: Date | null;
	excluded?: number[];
	googleRecurringEventId?: string | null;
	googleOriginalStartAt?: Date | null;
};

async function upsertRow(context: SyncContext, existing: EventRow | null, event: GoogleCalendarEvent, fields: LocalEventFields, extra: RowExtra = {}): Promise<void> {
	const updated = event.updated ? new Date(event.updated) : context.now;
	const values = {
		title: fields.title,
		description: fields.description,
		location: fields.location,
		attendees: JSON.stringify(fields.attendees),
		startsAt: fields.startsAt,
		endsAt: fields.endsAt,
		timeZone: fields.timeZone,
		reminderMinutes: fields.reminderMinutes,
		repeat: extra.repeat ?? "none",
		repeatDays: JSON.stringify(extra.repeatDays ?? []),
		repeatAnchorDay: extra.repeatAnchorDay ?? null,
		repeatUntil: extra.repeatUntil ?? null,
		excludedOccurrences: JSON.stringify(extra.excluded ?? []),
		googleLinkId: context.link.id,
		googleEventId: event.id,
		googleRecurringEventId: extra.googleRecurringEventId ?? null,
		googleOriginalStartAt: extra.googleOriginalStartAt ?? null,
		googleUpdatedAt: updated,
		googleSyncedAt: context.now,
		updatedAt: updated,
	};
	if (existing) {
		const moved = existing.startsAt.getTime() !== fields.startsAt.getTime();
		await context.db.update(calendarEvents).set({ ...values, ...(moved ? { lastRemindedStart: null } : {}) }).where(eq(calendarEvents.id, existing.id));
	} else {
		await context.db.insert(calendarEvents).values({ id: newId("evt"), userId: context.link.userId, mailboxId: null, color: normalizeCalendarColor(undefined), createdAt: context.now, ...values });
	}
}

/** Applies one item of a listing or of the changes since the sync token. */
export async function applyGoogleEvent(context: SyncContext, event: GoogleCalendarEvent, calendarZone: string): Promise<void> {
	// Working-location entries are not appointments.
	if (event.eventType === "workingLocation") return;
	const { db } = context;
	const updated = event.updated ? new Date(event.updated) : context.now;
	if (event.status === "cancelled") {
		const [row] = await db.select().from(calendarEvents).where(and(ownRows(context), eq(calendarEvents.googleEventId, event.id))).limit(1);
		if (row && !event.recurringEventId && localWins(row, updated)) {
			// Edited here after Google deleted it: the newer local copy goes back to Google as a new event.
			await db.update(calendarEvents).set(withoutGoogleIds).where(eq(calendarEvents.id, row.id));
			await queueGoogleCalendarPush(context.env, context.link.userId, { eventIds: [row.id] });
		} else if (row) {
			await db.delete(calendarEvents).where(eq(calendarEvents.id, row.id));
		}
		// A whole series is gone: so are its occurrences kept as rows.
		if (!event.recurringEventId) await db.delete(calendarEvents).where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, event.id)));
		const original = event.recurringEventId ? parseGoogleTime(event.originalStartTime, calendarZone) : null;
		if (event.recurringEventId && original) await excludeOnSeries(context, event.recurringEventId, original.at);
		return;
	}
	const existing = await findLocalRow(context, event);
	// Changed here after Google's version: the queued push carries the newer copy.
	if (existing?.googleLinkId === context.link.id && localWins(existing, updated)) {
		await db.update(calendarEvents).set({ googleSyncedAt: context.now }).where(eq(calendarEvents.id, existing.id));
		return;
	}
	// Invitations are answered from their email; only remember which Google event they are.
	if (existing?.responseStatus) {
		await db.update(calendarEvents).set({ googleLinkId: context.link.id, googleEventId: event.id, googleUpdatedAt: updated, googleSyncedAt: context.now }).where(eq(calendarEvents.id, existing.id));
		return;
	}
	const fields = googleEventToLocal(event, calendarZone, existing?.reminderMinutes ?? null);
	if (!fields) return;

	if (event.recurringEventId) {
		// One occurrence edited apart from its series: its own row, and a gap in the series.
		const original = parseGoogleTime(event.originalStartTime, calendarZone);
		if (original) await excludeOnSeries(context, event.recurringEventId, original.at);
		await upsertRow(context, existing, event, fields, { googleRecurringEventId: event.recurringEventId, googleOriginalStartAt: original?.at ?? null });
		return;
	}

	if (event.recurrence?.length) {
		const rule = parseGoogleRecurrence(event.recurrence, fields.startsAt, fields.timeZone);
		if (rule && rule.repeat !== "none") {
			// Occurrences listed one by one under an earlier rule are replaced by the series row.
			await db.delete(calendarEvents).where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, event.id), isNull(calendarEvents.googleOriginalStartAt)));
			const exceptions = await db
				.select({ at: calendarEvents.googleOriginalStartAt })
				.from(calendarEvents)
				.where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, event.id), isNotNull(calendarEvents.googleOriginalStartAt)));
			const previous = existing && existing.repeat !== "none" ? parseExcludedOccurrences(existing.excludedOccurrences) : [];
			const excluded = [...new Set([...previous, ...rule.excluded, ...exceptions.map((row) => row.at!.getTime())])].sort((a, b) => a - b);
			await upsertRow(context, existing, event, fields, { repeat: rule.repeat, repeatDays: rule.repeatDays, repeatAnchorDay: rule.repeatAnchorDay, repeatUntil: rule.repeatUntil, excluded });
			return;
		}
		await expandSeries(context, existing, event, calendarZone);
		return;
	}
	// No longer a series: occurrences kept as rows for its earlier rule go.
	await db.delete(calendarEvents).where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, event.id)));
	await upsertRow(context, existing, event, fields);
}

/** A rule the local model cannot express: keep its occurrences in a window as single rows. */
async function expandSeries(context: SyncContext, existing: EventRow | null, event: GoogleCalendarEvent, calendarZone: string): Promise<void> {
	const { db, client } = context;
	if (existing) await db.delete(calendarEvents).where(eq(calendarEvents.id, existing.id));
	const instances: GoogleCalendarEvent[] = [];
	let pageToken: string | undefined;
	let complete = false;
	for (let pages = 0; pages < MAX_INSTANCE_PAGES; pages += 1) {
		const page = await client.listInstances(event.id, {
			timeMin: new Date(context.now.getTime() - INSTANCE_PAST_DAYS * DAY_MS),
			timeMax: new Date(context.now.getTime() + INSTANCE_FUTURE_DAYS * DAY_MS),
			maxResults: MAX_INSTANCES,
			pageToken,
		});
		instances.push(...(page.items ?? []));
		pageToken = page.nextPageToken;
		if (!pageToken) {
			complete = true;
			break;
		}
	}
	const keep = new Set<string>();
	for (const instance of instances) {
		if (instance.status === "cancelled") continue;
		const fields = googleEventToLocal(instance, calendarZone);
		if (!fields) continue;
		keep.add(instance.id);
		const row = await findByGoogleId(context, instance.id);
		// An occurrence edited in Google keeps its original start, so it is told apart from plain ones.
		await upsertRow(context, row, instance, fields, { googleRecurringEventId: event.id, googleOriginalStartAt: row?.googleOriginalStartAt ?? null });
	}
	const stale = await db
		.select({ id: calendarEvents.id, googleEventId: calendarEvents.googleEventId })
		.from(calendarEvents)
		.where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, event.id)));
	// Only a complete window says an occurrence is gone; past the page cap, the rest is left as it is.
	if (!complete) return;
	const gone = stale.filter((row) => !keep.has(row.googleEventId ?? "")).map((row) => row.id);
	if (gone.length) await db.delete(calendarEvents).where(inArray(calendarEvents.id, gone));
}

/** Spread over a copy of a row (a moved occurrence, the rest of a split series): the copy is a new event in Google. */
export const withoutGoogleIds = { googleLinkId: null, googleEventId: null, googleRecurringEventId: null, googleOriginalStartAt: null, googleUpdatedAt: null } as const;

/**
 * Queues local writes for Google. Called after creating, editing or deleting events; costs one
 * query when the user has no link and never fails the action that called it. `deleted` are the
 * Google ids of rows already removed here.
 */
export async function queueGoogleCalendarPush(env: CloudflareEnv, userId: string, changes: { eventIds?: string[]; deleted?: (string | null | undefined)[] }): Promise<void> {
	try {
		const link = await getGoogleCalendarLink(env, userId);
		if (!link || link.status === "disabled") return;
		const eventIds = [...new Set(changes.eventIds ?? [])];
		const deleted = [...new Set((changes.deleted ?? []).filter((id): id is string => !!id))];
		for (let index = 0; index < Math.max(eventIds.length, deleted.length); index += PUSH_BATCH) {
			await env.OUTBOUND_QUEUE.send({ kind: "gcal.push", linkId: link.id, eventIds: eventIds.slice(index, index + PUSH_BATCH), deleted: deleted.slice(index, index + PUSH_BATCH) } satisfies GoogleCalendarQueueMessage);
		}
	} catch (error) {
		if (isMissingTableError(error) || isMissingColumnError(error)) return;
		console.error("Google Calendar push could not be queued", error);
	}
}

/** The Google ids of rows about to be deleted, read before the delete. */
export async function googleIdsOf(env: CloudflareEnv, userId: string, eventIds: string[]): Promise<string[]> {
	if (!eventIds.length) return [];
	try {
		const rows = await getDb(env)
			.select({ googleEventId: calendarEvents.googleEventId })
			.from(calendarEvents)
			.where(and(eq(calendarEvents.userId, userId), inArray(calendarEvents.id, eventIds), isNotNull(calendarEvents.googleEventId)));
		return rows.map((row) => row.googleEventId!);
	} catch (error) {
		if (isMissingColumnError(error)) return [];
		throw error;
	}
}

/**
 * After a full listing: events that exist only here, and this link's events changed here without
 * reaching Google (edited while the link was off, for instance), go to Google.
 */
async function pushLocalOnlyEvents(env: CloudflareEnv, link: LinkRow): Promise<void> {
	const rows = await getDb(env)
		.select()
		.from(calendarEvents)
		.where(and(
			eq(calendarEvents.userId, link.userId),
			isNull(calendarEvents.responseStatus),
			or(isNull(calendarEvents.googleEventId), eq(calendarEvents.googleLinkId, link.id)),
		));
	const pending = rows.filter((row) => !row.googleEventId || isUnpushed(row));
	await queueGoogleCalendarPush(env, link.userId, { eventIds: pending.map((row) => row.id) });
}

/** Sends local rows to Google. Transient failures throw, so the queue retries the message. */
export async function pushGoogleCalendarEvents(env: CloudflareEnv, message: Extract<GoogleCalendarQueueMessage, { kind: "gcal.push" }>): Promise<void> {
	const db = getDb(env);
	const [link] = await db.select().from(googleCalendarLinks).where(eq(googleCalendarLinks.id, message.linkId)).limit(1);
	if (!link || link.status === "disabled") return;
	const client = GoogleCalendarClient.fromEnv(env, link.googleEmail);
	const context: SyncContext = { env, db, client, link, now: new Date() };

	for (const googleEventId of message.deleted) {
		try {
			await client.deleteEvent(googleEventId);
		} catch (error) {
			if (isMissingEvent(error)) continue;
			if (isPermanentCalendarError(error)) {
				console.warn("Google Calendar refused a delete", { linkId: link.id, googleEventId, error: errorText(error) });
				continue;
			}
			throw error;
		}
	}

	for (const eventId of message.eventIds) {
		const [row] = await db.select().from(calendarEvents).where(and(eq(calendarEvents.id, eventId), eq(calendarEvents.userId, link.userId))).limit(1);
		// Gone since, or an invitation (answered from its email, and Google adds those itself).
		if (!row || row.responseStatus) continue;
		try {
			await pushRow(context, row);
		} catch (error) {
			if (isPermanentCalendarError(error)) {
				console.warn("Google Calendar refused an event", { linkId: link.id, eventId, error: errorText(error) });
				continue;
			}
			throw error;
		}
	}
}

async function pushRow(context: SyncContext, row: EventRow): Promise<void> {
	const { db, client, link } = context;
	const linked = row.googleEventId && row.googleLinkId === link.id ? row.googleEventId : null;
	const instance = !!(linked && row.googleRecurringEventId);
	let current: GoogleCalendarEvent | null = null;
	if (linked) {
		try {
			current = await client.getEvent(linked);
		} catch (error) {
			if (!isMissingEvent(error)) throw error;
		}
	}
	let saved: GoogleCalendarEvent;
	if (current && current.status !== "cancelled") {
		// Google changed after this row did: the sync brings that version instead.
		if (current.updated && toSeconds(new Date(current.updated)) > row.updatedAt.getTime()) return;
		const keepStarts = row.repeat !== "none" ? await exceptionStarts(context, linked!) : new Set<number>();
		saved = await client.patchEvent(linked!, localEventToGoogle(row, { current, instance, keepStarts }));
	} else {
		// An occurrence of a Google series cannot be recreated on its own once the series is gone.
		if (instance) return;
		// A retried push whose insert went through but was never recorded finds that event instead of making another.
		const earlier = await client.findByLocalId(row.id);
		saved = earlier
			? await client.patchEvent(earlier.id, localEventToGoogle(row, { current: earlier }))
			: await client.insertEvent(localEventToGoogle(row));
	}
	const updated = saved.updated ? new Date(saved.updated) : context.now;
	const ids = { googleLinkId: link.id, googleEventId: saved.id, googleUpdatedAt: updated, googleSyncedAt: context.now };
	// Settle the row on Google's version unless it changed again meanwhile; then only record the ids.
	const settled = await db
		.update(calendarEvents)
		.set({ ...ids, updatedAt: updated })
		.where(and(eq(calendarEvents.id, row.id), eq(calendarEvents.updatedAt, row.updatedAt)))
		.returning({ id: calendarEvents.id });
	if (!settled.length) await db.update(calendarEvents).set(ids).where(eq(calendarEvents.id, row.id));
}

async function exceptionStarts(context: SyncContext, seriesGoogleId: string): Promise<Set<number>> {
	const rows = await context.db
		.select({ at: calendarEvents.googleOriginalStartAt })
		.from(calendarEvents)
		.where(and(ownRows(context), eq(calendarEvents.googleRecurringEventId, seriesGoogleId), isNotNull(calendarEvents.googleOriginalStartAt)));
	return new Set(rows.map((row) => row.at!.getTime()));
}

/** Turns the link off; events already copied stay, and the link is not created again automatically. */
export async function disableGoogleCalendarLink(env: CloudflareEnv, userId: string): Promise<LinkRow | null> {
	const [row] = await getDb(env)
		.update(googleCalendarLinks)
		.set({ status: "disabled", syncCursor: serializeCalendarCursor({ phase: "incremental" }), updatedAt: new Date() })
		.where(eq(googleCalendarLinks.userId, userId))
		.returning();
	return row ?? null;
}

/** Turns a link back on (or starts it) and queues a step right away. */
export async function startGoogleCalendarSync(env: CloudflareEnv, userId: string): Promise<LinkRow | null> {
	const db = getDb(env);
	let link = await getGoogleCalendarLink(env, userId);
	if (!link) {
		await ensureGoogleCalendarLinks(env, userId);
		return getGoogleCalendarLink(env, userId);
	}
	if (link.status === "disabled") {
		const step = newStep();
		// The sync token may be old; a full listing matches existing rows by Google id.
		[link] = await db
			.update(googleCalendarLinks)
			.set({ status: "syncing", syncToken: null, syncCursor: serializeCalendarCursor({ phase: "initial" }, { step }), lastError: null, updatedAt: new Date() })
			.where(eq(googleCalendarLinks.id, link.id))
			.returning();
		await enqueueGoogleCalendarSync(env, link.id, step);
		return link;
	}
	const step = await claimGoogleCalendarSync(env, link.id);
	if (step) await enqueueGoogleCalendarSync(env, link.id, step);
	return getGoogleCalendarLink(env, userId);
}
