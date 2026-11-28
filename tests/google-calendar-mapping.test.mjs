import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-gcal-map-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
await build({
	entryPoints: { mapping: join(root, "src/lib/google-calendar/mapping-utils.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});
const m = await import(pathToFileURL(join(outDir, "mapping.mjs")).href);

const SP = "America/Sao_Paulo";
// Monday 23 Nov 2026, 10:00 in São Paulo (UTC-3).
const start = new Date("2026-11-23T13:00:00Z");

test("Google rules the local model expresses become series fields", () => {
	assert.deepEqual(m.parseGoogleRecurrence(["RRULE:FREQ=DAILY"], start, SP), { repeat: "daily", repeatDays: [], repeatAnchorDay: null, repeatUntil: null, excluded: [] });
	assert.equal(m.parseGoogleRecurrence(["RRULE:FREQ=WEEKLY"], start, SP).repeat, "weekly");
	assert.equal(m.parseGoogleRecurrence(["RRULE:FREQ=WEEKLY;BYDAY=MO"], start, SP).repeat, "weekly", "the start's own weekday is plain weekly");
	assert.deepEqual(m.parseGoogleRecurrence(["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;WKST=SU"], start, SP).repeatDays, [1, 3, 5]);
	assert.equal(m.parseGoogleRecurrence(["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"], start, SP).repeat, "weekdays");
	const monthly = m.parseGoogleRecurrence(["RRULE:FREQ=MONTHLY;BYMONTHDAY=15"], start, SP);
	assert.deepEqual([monthly.repeat, monthly.repeatAnchorDay], ["monthly", 15]);
	assert.equal(m.parseGoogleRecurrence(["RRULE:FREQ=MONTHLY"], start, SP).repeatAnchorDay, 23, "no BYMONTHDAY: the start's day in its zone");
});

test("UNTIL is inclusive in Google and exclusive here; EXDATE with a zone becomes exclusions", () => {
	const utc = m.parseGoogleRecurrence(["RRULE:FREQ=DAILY;UNTIL=20261130T130000Z"], start, SP);
	assert.equal(utc.repeatUntil.toISOString(), "2026-11-30T13:00:01.000Z");
	const dateOnly = m.parseGoogleRecurrence(["RRULE:FREQ=DAILY;UNTIL=20261130"], start, SP);
	assert.equal(dateOnly.repeatUntil.toISOString(), "2026-12-01T03:00:00.000Z", "the whole last day, midnight to midnight in the zone");
	const withGaps = m.parseGoogleRecurrence(["RRULE:FREQ=DAILY", "EXDATE;TZID=America/Sao_Paulo:20261124T100000,20261126T100000"], start, SP);
	assert.deepEqual(withGaps.excluded, [Date.parse("2026-11-24T13:00:00Z"), Date.parse("2026-11-26T13:00:00Z")]);
});

test("rules beyond the local model are reported as unsupported", () => {
	for (const rule of [
		["RRULE:FREQ=WEEKLY;INTERVAL=2"],
		["RRULE:FREQ=DAILY;COUNT=10"],
		["RRULE:FREQ=MONTHLY;BYDAY=2TU"],
		["RRULE:FREQ=YEARLY"],
		["RRULE:FREQ=MONTHLY;BYMONTHDAY=-1"],
		["RRULE:FREQ=DAILY", "RRULE:FREQ=WEEKLY"],
		["RRULE:FREQ=DAILY", "RDATE:20261201T100000Z"],
	]) assert.equal(m.parseGoogleRecurrence(rule, start, SP), null, rule.join(" "));
});

test("a Google event becomes local fields; all-day dates are midnights in the zone", () => {
	const timed = m.googleEventToLocal({
		id: "g1", summary: " Reunião ", start: { dateTime: "2026-11-23T10:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-11-23T11:00:00-03:00" },
		attendees: [{ email: "Ana@Cliente.com" }, { email: "lucas@luwei.com.br", self: true }, { email: "sala@resource.calendar.google.com", resource: true }],
		reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }, { method: "popup", minutes: 10 }] },
	}, "UTC");
	assert.equal(timed.title, "Reunião");
	assert.equal(timed.startsAt.toISOString(), "2026-11-23T13:00:00.000Z");
	assert.deepEqual(timed.attendees, ["ana@cliente.com"], "the user and rooms are not guests");
	assert.equal(timed.reminderMinutes, 10);
	assert.equal(timed.allDay, false);

	const allDay = m.googleEventToLocal({ id: "g2", start: { date: "2026-11-25" }, end: { date: "2026-11-27" }, reminders: { useDefault: true } }, SP, 30);
	assert.equal(allDay.startsAt.toISOString(), "2026-11-25T03:00:00.000Z");
	assert.equal(allDay.endsAt.toISOString(), "2026-11-27T03:00:00.000Z");
	assert.equal(allDay.title, "(sem título)");
	assert.equal(allDay.reminderMinutes, 30, "the account default keeps the row's own reminder");
	assert.equal(allDay.allDay, true);
	assert.equal(m.googleEventToLocal({ id: "g3", start: {} }, SP), null);
});

const local = (over = {}) => ({
	id: "evt_1", title: "Plantão", description: "", location: "Sala 2", attendees: '["ana@cliente.com"]',
	startsAt: new Date("2026-11-23T13:00:00Z"), endsAt: new Date("2026-11-23T14:00:00Z"), timeZone: SP,
	repeat: "none", repeatDays: "[]", repeatAnchorDay: null, repeatUntil: null, excludedOccurrences: "[]", reminderMinutes: null, ...over,
});

test("a local event becomes a Google body that records its id and never drops guests' answers", () => {
	const body = m.localEventToGoogle(local({ reminderMinutes: 15 }), {
		current: { id: "g1", attendees: [{ email: "ana@cliente.com", responseStatus: "accepted" }, { email: "bia@cliente.com", responseStatus: "declined" }, { email: "lucas@luwei.com.br", self: true, organizer: true }] },
	});
	assert.deepEqual(body.start, { dateTime: "2026-11-23T13:00:00.000Z", timeZone: SP });
	assert.deepEqual(body.recurrence, [], "a one-off event clears any rule");
	assert.deepEqual(body.reminders, { useDefault: false, overrides: [{ method: "popup", minutes: 15 }] });
	assert.equal(body.extendedProperties.private.mailflareId, "evt_1");
	assert.deepEqual(body.attendees, [{ email: "ana@cliente.com", responseStatus: "accepted" }, { email: "lucas@luwei.com.br", self: true, organizer: true }], "a removed guest goes, an answer stays");
	assert.equal(m.localEventToGoogle(local(), { instance: true }).recurrence, undefined, "an occurrence carries no rule");
});

test("local series become RRULE and EXDATE lines that read back to the same series", () => {
	const series = local({
		repeat: "weekdays", repeatDays: "[1,3,5]", repeatUntil: new Date("2026-12-24T03:00:00Z"),
		excludedOccurrences: JSON.stringify([Date.parse("2026-11-25T13:00:00Z"), Date.parse("2026-11-27T13:00:00Z")]),
	});
	const lines = m.localRecurrence(series, false, new Set([Date.parse("2026-11-27T13:00:00Z")]));
	assert.deepEqual(lines, ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261224T025959Z", "EXDATE;TZID=America/Sao_Paulo:20261125T100000"], "an occurrence Google keeps as an edited instance is not excluded");
	const back = m.parseGoogleRecurrence(lines, series.startsAt, SP);
	assert.equal(back.repeat, "weekdays");
	assert.deepEqual(back.repeatDays, [1, 3, 5]);
	assert.equal(back.repeatUntil.toISOString(), "2026-12-24T03:00:00.000Z");
	assert.deepEqual(back.excluded, [Date.parse("2026-11-25T13:00:00Z")]);
	assert.deepEqual(m.localRecurrence(local({ repeat: "monthly", repeatAnchorDay: 31 }), false), ["RRULE:FREQ=MONTHLY;BYMONTHDAY=31"]);
});

test("whole-day spans go to Google as all-day dates, with date exclusions", () => {
	const day = local({ startsAt: new Date("2026-11-25T03:00:00Z"), endsAt: new Date("2026-11-26T03:00:00Z"), repeat: "daily", excludedOccurrences: JSON.stringify([Date.parse("2026-11-27T03:00:00Z")]) });
	assert.equal(m.isAllDaySpan(day.startsAt, day.endsAt, SP), true);
	assert.equal(m.isAllDaySpan(day.startsAt, day.endsAt, "UTC"), false);
	const body = m.localEventToGoogle(day);
	assert.deepEqual([body.start, body.end], [{ date: "2026-11-25" }, { date: "2026-11-26" }]);
	assert.deepEqual(body.recurrence, ["RRULE:FREQ=DAILY", "EXDATE;VALUE=DATE:20261127"]);
});

test("a date-only UNTIL ends at the next local midnight, even across a daylight-saving change", () => {
	const ny = "America/New_York";
	// DST starts in New York on 14 Mar 2027: that local day lasts 23 hours.
	const rule = m.parseGoogleRecurrence(["RRULE:FREQ=DAILY;UNTIL=20270314"], new Date("2027-03-01T05:00:00Z"), ny);
	assert.equal(rule.repeatUntil.toISOString(), "2027-03-15T04:00:00.000Z");
});
