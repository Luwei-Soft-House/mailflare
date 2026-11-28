import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-gcal-sync-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		sync: join(root, "src/lib/google-calendar/sync.ts"),
		database: join(root, "server/runtime/sqlite-database.ts"),
		migrate: join(root, "server/runtime/migrate.ts"),
		deletion: join(root, "src/lib/accounts/deletion.ts"),
	},
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*"],
	logLevel: "silent",
});

const load = (name) => import(pathToFileURL(join(outDir, `${name}.mjs`)).href);
const sync = await load("sync");
const { SqliteDatabase } = await load("database");
const { applyMigrations } = await load("migrate");
const { transferAccountData } = await load("deletion");

const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const serviceAccount = JSON.stringify({ type: "service_account", client_email: "sync@test.iam.gserviceaccount.com", private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n` });

const SP = "America/Sao_Paulo";
const BASE = "/calendar/v3/calendars/primary/events";

/** An in-memory primary calendar behind the Calendar API paths the sync calls. */
function fakeCalendar() {
	let version = 0;
	let clock = Date.parse("2026-11-28T12:00:00Z");
	const tick = () => new Date((clock += 1000)).toISOString();
	const state = {
		events: new Map(),
		instances: new Map(),
		calls: [],
		expired: false,
		/** Scopes the token endpoint refuses, as the Admin Console does for an unauthorised scope. */
		refusedScopes: new Set(),
		created: 0,
		/** Instance listings that answer 503 before working again. */
		instanceFailures: 0,
	};
	const put = (event) => {
		version += 1;
		state.events.set(event.id, { ...event, _v: version, updated: event.updated ?? tick() });
	};
	const visible = ({ _v, ...event }) => event;
	const fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		const method = init.method ?? "GET";
		state.calls.push(`${method} ${url.pathname}${url.search}`);
		if (url.hostname === "oauth2.googleapis.com") {
			const assertion = new URLSearchParams(init.body).get("assertion");
			const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
			if (state.refusedScopes.has(claims.scope)) return Response.json({ error: "unauthorized_client" }, { status: 401 });
			return Response.json({ access_token: `token-${claims.scope}`, expires_in: 3600 });
		}
		assert.match(init.headers.get("Authorization"), /calendar$/, "calendar calls use the calendar-scoped token");
		const path = url.pathname;
		if (path === BASE && method === "GET" && url.searchParams.has("privateExtendedProperty")) {
			const [key, value] = url.searchParams.get("privateExtendedProperty").split("=");
			const found = [...state.events.values()].filter((event) => event.status !== "cancelled" && event.extendedProperties?.private?.[key] === value);
			return Response.json({ items: found.slice(0, 1).map(visible) });
		}
		if (path === BASE && method === "GET") {
			const token = url.searchParams.get("syncToken");
			if (token && state.expired) return Response.json({ error: { code: 410, message: "Sync token is no longer valid" } }, { status: 410 });
			const since = token ? Number(token.slice(1)) : 0;
			const all = [...state.events.values()].filter((event) => (token ? event._v > since : event.status !== "cancelled")).sort((a, b) => a._v - b._v);
			const offset = Number(url.searchParams.get("pageToken") ?? 0);
			const size = Number(url.searchParams.get("maxResults"));
			const page = all.slice(offset, offset + size).map(visible);
			const more = offset + size < all.length;
			return Response.json({ timeZone: SP, items: page, ...(more ? { nextPageToken: String(offset + size) } : { nextSyncToken: `v${version}` }) });
		}
		if (path === BASE && method === "POST") {
			const body = JSON.parse(init.body);
			const id = `new${++state.created}`;
			put({ ...body, id, status: "confirmed" });
			return Response.json(visible(state.events.get(id)));
		}
		const match = path.match(/^\/calendar\/v3\/calendars\/primary\/events\/([^/]+)(\/instances)?$/);
		const id = match && decodeURIComponent(match[1]);
		if (match?.[2]) {
			if (state.instanceFailures > 0) {
				state.instanceFailures -= 1;
				return Response.json({ error: { code: 503, message: "Backend Error" } }, { status: 503 });
			}
			const all = state.instances.get(id) ?? [];
			const offset = Number(url.searchParams.get("pageToken") ?? 0);
			const size = Number(url.searchParams.get("maxResults"));
			return Response.json({ items: all.slice(offset, offset + size), ...(offset + size < all.length ? { nextPageToken: String(offset + size) } : {}) });
		}
		const event = id && state.events.get(id);
		if (!event || event.status === "cancelled") return Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 });
		if (method === "GET") return Response.json(visible(event));
		if (method === "PATCH") {
			put({ ...event, ...JSON.parse(init.body), updated: undefined });
			return Response.json(visible(state.events.get(id)));
		}
		if (method === "DELETE") {
			put({ id, status: "cancelled", updated: undefined });
			return new Response(null, { status: 204 });
		}
		throw new Error(`unexpected ${method} ${path}`);
	};
	return { state, fetch, put, tick };
}

async function setup(t, { seed = true } = {}) {
	const database = new SqliteDatabase(join(outDir, `gcal-${Math.random().toString(36).slice(2)}.sqlite`));
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = Math.floor(Date.now() / 1000);
	const run = (sql, ...params) => database.db.prepare(sql).run(...params);
	run("INSERT INTO users (id, email, name, password_hash, time_zone, created_at) VALUES ('u1', 'ana@luweidev.com.br', 'Ana', 'x', 'America/Sao_Paulo', ?)", now);
	run("INSERT INTO domains (id, user_id, hostname, zone_id, created_at) VALUES ('d1', 'u1', 'luwei.com.br', 'zone', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('mb1', 'u1', 'd1', 'ana', 'personal', ?)", now);
	run("INSERT INTO gmail_links (id, mailbox_id, google_email, status, sync_cursor, created_at, updated_at) VALUES ('gl1', 'mb1', 'ana@luwei.com.br', 'active', '{}', ?, ?)", now, now);
	const queue = [];
	const env = { DB: database, GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccount, OUTBOUND_QUEUE: { send: async (message) => queue.push(message) } };
	const google = fakeCalendar();
	if (seed) {
		google.put({ id: "single", status: "confirmed", summary: "Reunião com cliente", location: "Sala 1", start: { dateTime: "2026-12-01T10:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-12-01T11:00:00-03:00", timeZone: SP }, attendees: [{ email: "cliente@example.com", responseStatus: "accepted" }, { email: "ana@luwei.com.br", self: true }], iCalUID: "single@google.com" });
		google.put({ id: "allday", status: "confirmed", summary: "Feriado", start: { date: "2026-12-25" }, end: { date: "2026-12-26" }, iCalUID: "allday@google.com" });
		google.put({ id: "weekly", status: "confirmed", summary: "Daily da equipe", start: { dateTime: "2026-11-23T09:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-11-23T09:15:00-03:00", timeZone: SP }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", "EXDATE;TZID=America/Sao_Paulo:20261125T090000"], iCalUID: "weekly@google.com" });
		google.put({ id: "weekly_20261127T120000Z", recurringEventId: "weekly", status: "confirmed", summary: "Daily (adiada)", originalStartTime: { dateTime: "2026-11-27T09:00:00-03:00", timeZone: SP }, start: { dateTime: "2026-11-27T14:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-11-27T14:15:00-03:00", timeZone: SP }, iCalUID: "weekly@google.com" });
		google.put({ id: "biweekly", status: "confirmed", summary: "Quinzenal", start: { dateTime: "2026-11-24T15:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-11-24T16:00:00-03:00", timeZone: SP }, recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2"], iCalUID: "biweekly@google.com" });
		google.state.instances.set("biweekly", [0, 14, 28].map((days) => {
			const at = new Date(Date.parse("2026-11-24T18:00:00Z") + days * 86_400_000);
			return { id: `biweekly_${days}`, recurringEventId: "biweekly", status: "confirmed", summary: "Quinzenal", start: { dateTime: at.toISOString(), timeZone: SP }, end: { dateTime: new Date(at.getTime() + 3_600_000).toISOString(), timeZone: SP }, updated: "2026-11-28T12:00:00.000Z" };
		}));
		google.put({ id: "office", status: "confirmed", eventType: "workingLocation", summary: "Escritório", start: { date: "2026-12-02" }, end: { date: "2026-12-03" } });
	}
	const originalFetch = globalThis.fetch;
	globalThis.fetch = google.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const drain = async () => {
		for (let step = 0; queue.length && step < 60; step += 1) {
			const message = queue.shift();
			assert.ok(sync.isGoogleCalendarQueueMessage(message), JSON.stringify(message));
			await sync.processGoogleCalendarQueueMessage(env, message);
		}
		assert.equal(queue.length, 0, "the queue settles");
	};
	const link = () => database.db.prepare("SELECT * FROM google_calendar_links WHERE user_id = 'u1'").get();
	const events = () => database.db.prepare("SELECT * FROM calendar_events WHERE user_id = 'u1' ORDER BY starts_at, title").all();
	const byGoogle = (id) => database.db.prepare("SELECT * FROM calendar_events WHERE google_event_id = ?").get(id);
	return { database, env, google, queue, drain, link, events, byGoogle, run };
}

test("a Gmail-linked personal mailbox starts its owner's calendar link, which imports the Google calendar", async (t) => {
	const { env, google, drain, link, events, byGoogle, run } = await setup(t);
	// A local event made before the link: it goes to Google after the first listing.
	run("INSERT INTO calendar_events (id, user_id, title, starts_at, ends_at, time_zone, attendees, created_at, updated_at) VALUES ('evt_local', 'u1', 'Consulta', ?, ?, ?, '[\"medico@example.com\"]', ?, ?)",
		Date.parse("2026-12-03T13:00:00Z") / 1000, Date.parse("2026-12-03T14:00:00Z") / 1000, SP, 1, 1);
	assert.equal((await sync.ensureGoogleCalendarLinks(env)).length, 1);
	assert.equal((await sync.ensureGoogleCalendarLinks(env)).length, 0, "one link per person");
	await drain();

	assert.equal(link().status, "active");
	assert.equal(link().google_email, "ana@luwei.com.br");
	assert.match(link().sync_token, /^v\d+$/);

	const single = byGoogle("single");
	assert.deepEqual([single.title, single.location, single.attendees, single.time_zone, single.repeat], ["Reunião com cliente", "Sala 1", '["cliente@example.com"]', SP, "none"]);
	assert.equal(single.starts_at, Date.parse("2026-12-01T13:00:00Z") / 1000);

	const allDay = byGoogle("allday");
	assert.deepEqual([allDay.starts_at, allDay.ends_at], [Date.parse("2026-12-25T03:00:00Z") / 1000, Date.parse("2026-12-26T03:00:00Z") / 1000]);

	const weekly = byGoogle("weekly");
	assert.deepEqual([weekly.repeat, weekly.repeat_days], ["weekdays", "[1,3,5]"]);
	assert.deepEqual(JSON.parse(weekly.excluded_occurrences), [Date.parse("2026-11-25T12:00:00Z"), Date.parse("2026-11-27T12:00:00Z")], "the EXDATE and the moved occurrence are gaps in the series");
	const moved = byGoogle("weekly_20261127T120000Z");
	assert.deepEqual([moved.title, moved.repeat, moved.google_recurring_event_id, moved.google_original_start_at], ["Daily (adiada)", "none", "weekly", Date.parse("2026-11-27T12:00:00Z") / 1000]);

	const biweekly = events().filter((row) => row.google_recurring_event_id === "biweekly");
	assert.deepEqual(biweekly.map((row) => row.google_event_id), ["biweekly_0", "biweekly_14", "biweekly_28"], "a rule without a local equivalent is kept as its occurrences");
	assert.equal(byGoogle("biweekly"), undefined);
	assert.equal(byGoogle("office"), undefined, "working-location entries are skipped");

	// The local-only event was created in Google, carrying its local id.
	const pushed = events().find((row) => row.id === "evt_local");
	assert.equal(pushed.google_event_id, "new1");
	const remote = google.state.events.get("new1");
	assert.equal(remote.summary, "Consulta");
	assert.equal(remote.extendedProperties.private.mailflareId, "evt_local");
	assert.deepEqual(remote.attendees, [{ email: "medico@example.com" }]);
	assert.ok(google.state.calls.some((call) => call.startsWith(`POST ${BASE}?sendUpdates=none`)), "guests are never emailed");

	// The next incremental pass sees that create and leaves a single row.
	const step = await sync.claimGoogleCalendarSync(env, link().id);
	env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step });
	await drain();
	assert.equal(events().filter((row) => row.title === "Consulta").length, 1);
});

test("changes in Google reach the local calendar: edits, deletions, cancelled occurrences, an expired token", async (t) => {
	const { env, google, drain, link, events, byGoogle } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const before = events().length;

	google.put({ ...google.state.events.get("single"), summary: "Reunião remarcada", start: { dateTime: "2026-12-02T10:00:00-03:00", timeZone: SP }, end: { dateTime: "2026-12-02T11:30:00-03:00", timeZone: SP }, updated: undefined });
	google.put({ id: "allday", status: "cancelled" });
	google.put({ id: "weekly_20261130T120000Z", recurringEventId: "weekly", status: "cancelled", originalStartTime: { dateTime: "2026-11-30T09:00:00-03:00", timeZone: SP } });
	const step = await sync.claimGoogleCalendarSync(env, link().id);
	env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step });
	await drain();

	assert.equal(byGoogle("single").title, "Reunião remarcada");
	assert.equal(byGoogle("single").ends_at, Date.parse("2026-12-02T14:30:00Z") / 1000);
	assert.equal(byGoogle("allday"), undefined);
	assert.ok(JSON.parse(byGoogle("weekly").excluded_occurrences).includes(Date.parse("2026-11-30T12:00:00Z")));
	assert.equal(events().length, before - 1);

	// Google drops the sync token: everything is listed again and matched by id.
	google.state.expired = true;
	const again = await sync.claimGoogleCalendarSync(env, link().id);
	env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step: again });
	google.state.expired = false;
	await drain();
	assert.equal(events().length, before - 1, "a full relisting duplicates nothing");
	assert.equal(link().status, "active");
});

test("local edits and deletions go to Google; the side that changed last wins", async (t) => {
	const { env, google, drain, link, byGoogle, run } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const single = byGoogle("single");

	// Edited here, after Google's version: the change is sent, the guest's answer kept.
	run("UPDATE calendar_events SET title = 'Reunião (sala 3)', location = 'Sala 3', attendees = '[\"cliente@example.com\",\"socio@example.com\"]', updated_at = ? WHERE id = ?", Math.floor(Date.parse("2026-11-28T13:00:00Z") / 1000), single.id);
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: [single.id] });
	await drain();
	const remote = google.state.events.get("single");
	assert.equal(remote.summary, "Reunião (sala 3)");
	assert.deepEqual(remote.attendees, [{ email: "cliente@example.com", responseStatus: "accepted" }, { email: "ana@luwei.com.br", self: true }, { email: "socio@example.com" }]);
	assert.ok(google.state.calls.some((call) => call.startsWith(`PATCH ${BASE}/single?sendUpdates=none`)));

	// Google changed after the row did: the push leaves it alone and the sync brings Google's copy.
	run("UPDATE calendar_events SET title = 'Versão antiga', updated_at = ? WHERE id = ?", Math.floor(Date.parse("2026-11-28T12:00:30Z") / 1000), single.id);
	google.put({ ...google.state.events.get("single"), summary: "Versão do Google", updated: "2026-11-28T15:00:00.000Z" });
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: [single.id] });
	await drain();
	assert.equal(google.state.events.get("single").summary, "Versão do Google");
	const step = await sync.claimGoogleCalendarSync(env, link().id);
	env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step });
	await drain();
	assert.equal(byGoogle("single").title, "Versão do Google");

	// A row edited here after Google's last version is not overwritten by an older listing item.
	run("UPDATE calendar_events SET title = 'Mais nova aqui', updated_at = ? WHERE id = ?", Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000), byGoogle("allday").id);
	google.put({ ...google.state.events.get("allday"), description: "toque", updated: "2026-11-28T16:00:00.000Z" });
	const next = await sync.claimGoogleCalendarSync(env, link().id);
	env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step: next });
	await drain();
	assert.equal(byGoogle("allday").title, "Mais nova aqui");

	// Deleted here: removed there, without emailing guests.
	const googleIds = await sync.googleIdsOf(env, "u1", [byGoogle("single").id]);
	run("DELETE FROM calendar_events WHERE google_event_id = 'single'");
	await sync.queueGoogleCalendarPush(env, "u1", { deleted: googleIds });
	await drain();
	assert.equal(google.state.events.get("single").status, "cancelled");
	assert.ok(google.state.calls.some((call) => call === `DELETE ${BASE}/single?sendUpdates=none`));
});

test("editing a series keeps Google's edited occurrences and does not exclude them", async (t) => {
	const { env, google, drain, byGoogle, run } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const weekly = byGoogle("weekly");
	run("UPDATE calendar_events SET title = 'Daily (nova pauta)', updated_at = ? WHERE id = ?", Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000), weekly.id);
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: [weekly.id] });
	await drain();
	const remote = google.state.events.get("weekly");
	assert.equal(remote.summary, "Daily (nova pauta)");
	assert.deepEqual(remote.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR", "EXDATE;TZID=America/Sao_Paulo:20261125T090000"], "the moved 27/11 occurrence is not turned into a deletion");
});

test("a scope the Admin Console has not authorised marks the link with an actionable error; turning it off is kept", async (t) => {
	const { env, google, drain, link, queue, run } = await setup(t);
	// Another address, so no calendar token is cached for it yet.
	run("UPDATE gmail_links SET google_email = 'bia@luwei.com.br'");
	google.state.refusedScopes.add("https://www.googleapis.com/auth/calendar");
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	assert.equal(link().status, "error");
	assert.match(link().last_error, /auth\/calendar scope under domain-wide delegation/);

	await sync.disableGoogleCalendarLink(env, "u1");
	assert.equal(link().status, "disabled");
	assert.equal((await sync.ensureGoogleCalendarLinks(env)).length, 0, "a link turned off is not created again");
	await sync.runScheduledGoogleCalendarSync(env);
	await drain();
	assert.equal(link().status, "disabled", "the cron leaves it off");
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: ["x"] });
	assert.equal(queue.length, 0, "nothing is pushed while it is off");

	google.state.refusedScopes.clear();
	await sync.startGoogleCalendarSync(env, "u1");
	await drain();
	assert.equal(link().status, "active");
});

async function syncNow(env, link) {
	const step = await sync.claimGoogleCalendarSync(env, link().id);
	assert.ok(step, "the link can be claimed");
	await env.OUTBOUND_QUEUE.send({ kind: "gcal.sync", linkId: link().id, step });
}

test("a full relisting removes rows Google deleted while the sync token was unusable", async (t) => {
	const { env, google, drain, link, byGoogle } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	assert.ok(byGoogle("single"));
	// Deleted in Google, and the change is never seen incrementally because the token expired.
	google.put({ id: "single", status: "cancelled" });
	google.state.expired = true;
	await syncNow(env, link);
	google.state.expired = false;
	await drain();
	assert.equal(byGoogle("single"), undefined);
	assert.ok(byGoogle("weekly"), "events still in Google stay");
	assert.ok(byGoogle("weekly_20261127T120000Z"), "edited occurrences listed again stay");
	assert.equal(link().status, "active");
});

test("a page whose items fail for a passing reason is applied again before the cursor moves", async (t) => {
	const { env, google, drain, link, byGoogle, events } = await setup(t);
	google.state.instanceFailures = 1;
	await sync.ensureGoogleCalendarLinks(env);
	// The first attempt fails on the biweekly expansion and is retried with a delay.
	const first = env.OUTBOUND_QUEUE;
	const delays = [];
	env.OUTBOUND_QUEUE = { send: async (message, options) => { delays.push(options?.delaySeconds ?? 0); await first.send(message); } };
	await drain();
	assert.ok(delays.includes(60), "the retry waits");
	assert.deepEqual(events().filter((row) => row.google_recurring_event_id === "biweekly").map((row) => row.google_event_id), ["biweekly_0", "biweekly_14", "biweekly_28"]);
	assert.ok(byGoogle("single"));
	assert.equal(link().status, "active");
});

test("a deletion in Google loses to a newer edit made here, which goes back as a new event", async (t) => {
	const { env, google, drain, link, events, run } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	run("UPDATE calendar_events SET title = 'Ainda vale', updated_at = ? WHERE google_event_id = 'single'", Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000));
	google.put({ id: "single", status: "cancelled", updated: "2026-11-28T18:00:00.000Z" });
	await syncNow(env, link);
	await drain();
	const kept = events().find((row) => row.title === "Ainda vale");
	assert.ok(kept, "the newer local copy is kept");
	assert.notEqual(kept.google_event_id, "single");
	assert.equal(google.state.events.get(kept.google_event_id).summary, "Ainda vale", "and recreated in Google");
});

test("a series that becomes a single event drops the occurrences kept for it", async (t) => {
	const { env, google, drain, link, events, byGoogle } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	assert.equal(events().filter((row) => row.google_recurring_event_id === "biweekly").length, 3);
	google.put({ ...google.state.events.get("biweekly"), recurrence: undefined, updated: undefined });
	google.put({ ...google.state.events.get("weekly"), recurrence: undefined, updated: undefined });
	await syncNow(env, link);
	await drain();
	assert.equal(events().filter((row) => row.google_recurring_event_id === "biweekly").length, 0);
	assert.equal(byGoogle("biweekly").repeat, "none");
	assert.equal(byGoogle("weekly_20261127T120000Z"), undefined, "the moved occurrence of the former series goes too");
	assert.equal(byGoogle("weekly").repeat, "none");
});

test("occurrences of a long unsupported series are read across instance pages", async (t) => {
	const { env, google, drain, events } = await setup(t);
	google.state.instances.set("biweekly", Array.from({ length: 260 }, (_, index) => {
		const at = new Date(Date.parse("2026-11-24T18:00:00Z") + index * 86_400_000);
		return { id: `biweekly_${index}`, recurringEventId: "biweekly", status: "confirmed", summary: "Quinzenal", start: { dateTime: at.toISOString(), timeZone: SP }, end: { dateTime: new Date(at.getTime() + 3_600_000).toISOString(), timeZone: SP }, updated: "2026-11-28T12:00:00.000Z" };
	}));
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	assert.equal(events().filter((row) => row.google_recurring_event_id === "biweekly").length, 260);
});

test("an edit here in the same second as Google's version still wins: rows track unpushed edits explicitly", async (t) => {
	const { env, google, drain, byGoogle, run } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const row = byGoogle("single");
	// Google changed at …:00.400 and the row was edited here at …:00.900, stored as …:00.
	google.put({ ...google.state.events.get("single"), summary: "Google", updated: "2026-11-28T17:00:00.400Z" });
	run("UPDATE calendar_events SET title = 'Daqui', updated_at = ? WHERE id = ?", Date.parse("2026-11-28T17:00:00Z") / 1000, row.id);
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: [row.id] });
	await drain();
	assert.equal(google.state.events.get("single").summary, "Daqui");
});

test("relinking the mailbox to another Google account moves the calendar to it", async (t) => {
	const { env, drain, link, run, database } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const before = link();
	run("UPDATE gmail_links SET google_email = 'ana.nova@luwei.com.br'");
	assert.equal((await sync.ensureGoogleCalendarLinks(env)).length, 1);
	await drain();
	assert.equal(link().google_email, "ana.nova@luwei.com.br");
	assert.notEqual(link().id, before.id);
	const stale = database.db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE google_link_id = ?").get(before.id).n;
	assert.ok(stale > 0, "events of the former account stay here, no longer mirrored");
});

test("a retried push finds the event its earlier attempt created instead of creating another", async (t) => {
	const { env, google, drain, run, events } = await setup(t, { seed: false });
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	run("INSERT INTO calendar_events (id, user_id, title, starts_at, ends_at, time_zone, created_at, updated_at) VALUES ('evt_retry', 'u1', 'Tentativa', ?, ?, ?, 1, 1)",
		Date.parse("2026-12-03T13:00:00Z") / 1000, Date.parse("2026-12-03T14:00:00Z") / 1000, SP);
	// The first attempt reached Google, but the worker stopped before recording the id.
	google.put({ id: "lost", status: "confirmed", summary: "Tentativa", start: { dateTime: "2026-12-03T13:00:00Z" }, end: { dateTime: "2026-12-03T14:00:00Z" }, extendedProperties: { private: { mailflareId: "evt_retry" } } });
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: ["evt_retry"] });
	await drain();
	assert.equal(events().find((row) => row.id === "evt_retry").google_event_id, "lost");
	assert.equal([...google.state.events.values()].filter((event) => event.summary === "Tentativa").length, 1);
});

test("edits made while the link was off reach Google when it is turned back on", async (t) => {
	const { env, google, drain, link, byGoogle, run } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	await sync.disableGoogleCalendarLink(env, "u1");
	run("UPDATE calendar_events SET title = 'Editado desligado', updated_at = ? WHERE google_event_id = 'single'", Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000));
	await sync.queueGoogleCalendarPush(env, "u1", { eventIds: [byGoogle("single").id] });
	await drain();
	assert.equal(google.state.events.get("single").summary, "Reunião com cliente", "nothing goes while off");
	await sync.startGoogleCalendarSync(env, "u1");
	await drain();
	assert.equal(link().status, "active");
	assert.equal(google.state.events.get("single").summary, "Editado desligado");
	assert.equal(byGoogle("single").title, "Editado desligado");
});

test("events handed to another account leave the former owner's link and go to the recipient's calendar", async (t) => {
	const { env, google, drain, run, database } = await setup(t);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const now = Math.floor(Date.now() / 1000);
	run("INSERT INTO users (id, email, name, password_hash, time_zone, created_at) VALUES ('u2', 'bia@luweidev.com.br', 'Bia', 'x', 'America/Sao_Paulo', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('mb2', 'u2', 'd1', 'bia', 'personal', ?)", now);
	run("INSERT INTO gmail_links (id, mailbox_id, google_email, status, sync_cursor, created_at, updated_at) VALUES ('gl2', 'mb2', 'bia@luwei.com.br', 'active', '{}', ?, ?)", now, now);
	await sync.ensureGoogleCalendarLinks(env);
	await drain();
	const before = google.state.created;
	await transferAccountData(env, "u1", "Ana", "u2");
	await drain();
	const moved = database.db.prepare("SELECT google_link_id, google_event_id FROM calendar_events WHERE user_id = 'u2' AND title = 'Reunião com cliente'").get();
	const bia = database.db.prepare("SELECT id FROM google_calendar_links WHERE user_id = 'u2'").get();
	assert.equal(moved.google_link_id, bia.id, "linked to the recipient's calendar");
	assert.ok(google.state.created > before, "created there as new events");
});
