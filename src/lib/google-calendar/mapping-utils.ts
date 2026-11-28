/**
 * Translation between Google Calendar events and local calendar rows. Pure functions, so the
 * rules (recurrence, all-day days, exclusions, attendees) are tested without Google.
 *
 * The local model knows five repeats: daily, weekly (every 7 days), "weekdays" (the listed days
 * of the week), monthly (a day of the month) and none, each optionally until an exclusive end.
 * Google rules beyond that (intervals, counts, "second Tuesday"...) are reported as unsupported
 * and the caller keeps such a series as separate occurrences instead of a series row.
 */
import { dateFromZonedFields, normalizeTimeZone, zonedDateFields } from "@/lib/time/utils";
import type { CalendarRepeatFields, GoogleCalendarEvent, GoogleEventAttendee, GoogleEventTime, LocalEventFields } from "./google-calendar-types";

const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const DAY_MS = 86_400_000;
export const WEEKDAY_DEFAULT = [1, 2, 3, 4, 5];

function pad(value: number, length = 2): string {
	return String(value).padStart(length, "0");
}

/** `YYYYMMDDTHHMMSSZ` */
export function formatRfcUtc(value: Date): string {
	return `${value.getUTCFullYear()}${pad(value.getUTCMonth() + 1)}${pad(value.getUTCDate())}T${pad(value.getUTCHours())}${pad(value.getUTCMinutes())}${pad(value.getUTCSeconds())}Z`;
}

/** Wall-clock `YYYYMMDDTHHMMSS` of an instant in a zone. */
function formatRfcLocal(value: Date, timeZone: string): string {
	const f = zonedDateFields(value, timeZone);
	return `${f.getUTCFullYear()}${pad(f.getUTCMonth() + 1)}${pad(f.getUTCDate())}T${pad(f.getUTCHours())}${pad(f.getUTCMinutes())}${pad(f.getUTCSeconds())}`;
}

function formatRfcDate(value: Date, timeZone: string): string {
	const f = zonedDateFields(value, timeZone);
	return `${f.getUTCFullYear()}${pad(f.getUTCMonth() + 1)}${pad(f.getUTCDate())}`;
}

function isoDate(value: Date, timeZone: string): string {
	const f = zonedDateFields(value, timeZone);
	return `${f.getUTCFullYear()}-${pad(f.getUTCMonth() + 1)}-${pad(f.getUTCDate())}`;
}

/** Midnight of a calendar date in a zone. */
function midnight(year: number, month: number, day: number, timeZone: string): Date {
	return dateFromZonedFields(new Date(Date.UTC(year, month - 1, day)), timeZone);
}

/** An RFC 5545 date or date-time value (`20261120`, `20261120T100000`, `20261120T130000Z`) as an instant. */
export function parseRfcDateValue(value: string, timeZone: string): Date | null {
	const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
	if (!match) return null;
	const [, y, mo, d, h, mi, s, z] = match;
	if (h === undefined) return midnight(Number(y), Number(mo), Number(d), timeZone);
	if (z) return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
	return dateFromZonedFields(new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s))), timeZone);
}

/** A Calendar API time as an instant; all-day dates are midnight in `fallbackZone`. */
export function parseGoogleTime(value: GoogleEventTime | undefined, fallbackZone: string): { at: Date; allDay: boolean } | null {
	if (!value) return null;
	if (value.dateTime) {
		const at = new Date(value.dateTime);
		return Number.isNaN(at.getTime()) ? null : { at, allDay: false };
	}
	const match = value.date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.date) : null;
	if (!match) return null;
	return { at: midnight(Number(match[1]), Number(match[2]), Number(match[3]), normalizeTimeZone(value.timeZone || fallbackZone)), allDay: true };
}

/**
 * Reads a Google `recurrence` list into local repeat fields, or null when the rule has no local
 * equivalent. `start` and `timeZone` are the series' first start and zone.
 */
export function parseGoogleRecurrence(lines: readonly string[] | undefined, start: Date, timeZone: string): CalendarRepeatFields | null {
	if (!lines?.length) return { repeat: "none", repeatDays: [], repeatAnchorDay: null, repeatUntil: null, excluded: [] };
	let rule: Map<string, string> | null = null;
	const excluded: number[] = [];
	for (const raw of lines) {
		const line = raw.trim();
		const colon = line.indexOf(":");
		if (colon < 0) return null;
		const head = line.slice(0, colon).toUpperCase();
		const value = line.slice(colon + 1);
		const name = head.split(";")[0];
		if (name === "RRULE") {
			if (rule) return null; // several rules
			rule = new Map(value.split(";").map((part) => {
				const [key, ...rest] = part.split("=");
				return [key.toUpperCase(), rest.join("=").toUpperCase()] as [string, string];
			}));
		} else if (name === "EXDATE") {
			// Zone names are case-sensitive: read them from the line as written.
			const zone = /;TZID=([^;]+)/i.exec(line.slice(0, colon))?.[1];
			const zoneName = zone ? normalizeTimeZone(zone.replace(/^"|"$/g, "")) : timeZone;
			for (const item of value.split(",")) {
				const at = parseRfcDateValue(item, zoneName);
				if (!at) return null;
				excluded.push(at.getTime());
			}
		} else {
			return null; // RDATE and anything else
		}
	}
	if (!rule) return null;
	for (const key of rule.keys()) {
		if (!["FREQ", "BYDAY", "BYMONTHDAY", "UNTIL", "INTERVAL", "WKST"].includes(key)) return null;
	}
	if (rule.has("INTERVAL") && rule.get("INTERVAL") !== "1") return null;
	const startFields = zonedDateFields(start, timeZone);
	let repeatUntil: Date | null = null;
	const until = rule.get("UNTIL");
	if (until) {
		const at = parseRfcDateValue(until, timeZone);
		if (!at) return null;
		// UNTIL is inclusive; the local end is exclusive. A date-only UNTIL covers that whole day, up to
		// the next local midnight (a calendar day, not 24 hours, across a daylight-saving change).
		const day = /^(\d{4})(\d{2})(\d{2})$/.exec(until);
		repeatUntil = day ? midnight(Number(day[1]), Number(day[2]), Number(day[3]) + 1, timeZone) : new Date(at.getTime() + 1000);
	}
	const days = rule.get("BYDAY")?.split(",").filter(Boolean) ?? [];
	if (days.some((day) => !BYDAY.includes(day))) return null; // "1TU", "-1FR"...
	const dayNumbers = [...new Set(days.map((day) => BYDAY.indexOf(day)))].sort((a, b) => a - b);
	const freq = rule.get("FREQ");
	const base = { repeatUntil, excluded: [...new Set(excluded)].sort((a, b) => a - b) };
	if (freq === "DAILY" && !rule.has("BYMONTHDAY")) {
		return dayNumbers.length
			? { repeat: "weekdays", repeatDays: dayNumbers, repeatAnchorDay: null, ...base }
			: { repeat: "daily", repeatDays: [], repeatAnchorDay: null, ...base };
	}
	if (freq === "WEEKLY" && !rule.has("BYMONTHDAY")) {
		if (!dayNumbers.length || (dayNumbers.length === 1 && dayNumbers[0] === startFields.getUTCDay())) {
			return { repeat: "weekly", repeatDays: [], repeatAnchorDay: null, ...base };
		}
		return { repeat: "weekdays", repeatDays: dayNumbers, repeatAnchorDay: null, ...base };
	}
	if (freq === "MONTHLY" && !dayNumbers.length) {
		const byMonthDay = rule.get("BYMONTHDAY");
		if (byMonthDay && !/^([1-9]|[12]\d|3[01])$/.test(byMonthDay)) return null;
		return { repeat: "monthly", repeatDays: [], repeatAnchorDay: byMonthDay ? Number(byMonthDay) : startFields.getUTCDate(), ...base };
	}
	return null;
}

/** True when the row spans whole days in its zone, which Google stores as an all-day event. */
export function isAllDaySpan(startsAt: Date, endsAt: Date, timeZone: string): boolean {
	const zone = normalizeTimeZone(timeZone);
	const start = zonedDateFields(startsAt, zone);
	const end = zonedDateFields(endsAt, zone);
	const atMidnight = (f: Date) => f.getUTCHours() === 0 && f.getUTCMinutes() === 0 && f.getUTCSeconds() === 0;
	return endsAt > startsAt && atMidnight(start) && atMidnight(end);
}

function guestEmails(attendees: readonly GoogleEventAttendee[] | undefined): string[] {
	return [...new Set((attendees ?? [])
		.filter((attendee) => attendee.email && !attendee.self && !attendee.resource)
		.map((attendee) => attendee.email!.trim().toLowerCase()))];
}

/** The local fields of a non-cancelled Google event, or null when it has no usable start. */
export function googleEventToLocal(event: GoogleCalendarEvent, calendarZone: string, currentReminder: number | null = null): LocalEventFields | null {
	const zone = normalizeTimeZone(event.start?.timeZone || calendarZone);
	const start = parseGoogleTime(event.start, zone);
	if (!start) return null;
	const end = parseGoogleTime(event.end, zone);
	const endsAt = end && end.at > start.at ? end.at : new Date(start.at.getTime() + (start.allDay ? DAY_MS : 30 * 60_000));
	const popup = (event.reminders?.overrides ?? [])
		.filter((item) => typeof item.minutes === "number" && item.minutes >= 0 && item.minutes <= 40_320)
		.map((item) => item.minutes!)
		.sort((a, b) => a - b)[0];
	return {
		title: (event.summary ?? "").trim().slice(0, 500) || "(sem título)",
		description: (event.description ?? "").slice(0, 20_000),
		location: (event.location ?? "").slice(0, 1_000),
		attendees: guestEmails(event.attendees),
		startsAt: start.at,
		endsAt,
		timeZone: zone,
		// The account default ("useDefault") has no local equivalent: keep what the row had.
		reminderMinutes: popup ?? (event.reminders?.useDefault ? currentReminder : null),
		allDay: start.allDay,
	};
}

export type LocalEventForGoogle = {
	id: string;
	title: string;
	description: string;
	location: string;
	attendees: string;
	startsAt: Date;
	endsAt: Date;
	timeZone: string | null;
	repeat: CalendarRepeatFields["repeat"];
	repeatDays: string;
	repeatAnchorDay: number | null;
	repeatUntil: Date | null;
	excludedOccurrences: string;
	reminderMinutes: number | null;
};

function parseJsonArray(value: string): unknown[] {
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/**
 * The `recurrence` lines for a local series. `keepStarts` are original starts of occurrences
 * that Google holds as edited instances: excluding them would delete those instances there.
 */
export function localRecurrence(event: LocalEventForGoogle, allDay: boolean, keepStarts: ReadonlySet<number> = new Set()): string[] | undefined {
	if (event.repeat === "none") return undefined;
	const zone = normalizeTimeZone(event.timeZone);
	const parts: string[] = [];
	if (event.repeat === "daily") parts.push("FREQ=DAILY");
	else if (event.repeat === "weekly") parts.push("FREQ=WEEKLY");
	else if (event.repeat === "monthly") parts.push("FREQ=MONTHLY", `BYMONTHDAY=${event.repeatAnchorDay ?? zonedDateFields(event.startsAt, zone).getUTCDate()}`);
	else {
		const days = parseJsonArray(event.repeatDays).filter((day): day is number => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6);
		parts.push("FREQ=WEEKLY", `BYDAY=${(days.length ? [...new Set(days)].sort((a, b) => a - b) : WEEKDAY_DEFAULT).map((day) => BYDAY[day]).join(",")}`);
	}
	if (event.repeatUntil) {
		// Local end is exclusive, UNTIL inclusive: the last second before it.
		const last = new Date(event.repeatUntil.getTime() - 1000);
		parts.push(`UNTIL=${allDay ? formatRfcDate(last, zone) : formatRfcUtc(last)}`);
	}
	const lines = [`RRULE:${parts.join(";")}`];
	const excluded = parseJsonArray(event.excludedOccurrences)
		.filter((value): value is number => Number.isSafeInteger(value) && !keepStarts.has(value as number))
		.sort((a, b) => a - b);
	if (excluded.length) {
		lines.push(allDay
			? `EXDATE;VALUE=DATE:${excluded.map((at) => formatRfcDate(new Date(at), zone)).join(",")}`
			: `EXDATE;TZID=${zone}:${excluded.map((at) => formatRfcLocal(new Date(at), zone)).join(",")}`);
	}
	return lines;
}

/**
 * The Calendar API body for a local row. `current` is Google's copy, when there is one: guests
 * already on it keep their answers, and the user's own entry and the organizer stay.
 */
export function localEventToGoogle(
	event: LocalEventForGoogle,
	options: { current?: GoogleCalendarEvent | null; instance?: boolean; keepStarts?: ReadonlySet<number> } = {},
): Partial<GoogleCalendarEvent> {
	const zone = normalizeTimeZone(event.timeZone);
	const allDay = isAllDaySpan(event.startsAt, event.endsAt, zone);
	const emails = [...new Set(parseJsonArray(event.attendees).filter((value): value is string => typeof value === "string").map((value) => value.trim().toLowerCase()).filter(Boolean))];
	const existing = options.current?.attendees ?? [];
	const kept = existing.filter((attendee) => attendee.self || attendee.organizer || attendee.resource || (attendee.email && emails.includes(attendee.email.toLowerCase())));
	const known = new Set(kept.map((attendee) => attendee.email?.toLowerCase()).filter(Boolean));
	const attendees = [...kept, ...emails.filter((email) => !known.has(email)).map((email) => ({ email }))];
	const body: Partial<GoogleCalendarEvent> = {
		summary: event.title,
		description: event.description,
		location: event.location,
		start: allDay ? { date: isoDate(event.startsAt, zone) } : { dateTime: event.startsAt.toISOString(), timeZone: zone },
		end: allDay ? { date: isoDate(event.endsAt, zone) } : { dateTime: event.endsAt.toISOString(), timeZone: zone },
		reminders: event.reminderMinutes === null ? { useDefault: true } : { useDefault: false, overrides: [{ method: "popup", minutes: event.reminderMinutes }] },
		extendedProperties: { private: { mailflareId: event.id } },
	};
	if (attendees.length || existing.length) body.attendees = attendees;
	if (!options.instance) {
		// A one-off event sends an empty list so a series turned into a single event loses its rule.
		body.recurrence = localRecurrence(event, allDay, options.keepStarts) ?? [];
	}
	return body;
}
