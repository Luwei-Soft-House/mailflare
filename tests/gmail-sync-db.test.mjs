import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-gmail-sync-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		sync: join(root, "src/lib/gmail/sync.ts"),
		outbound: join(root, "src/lib/gmail/outbound.ts"),
		database: join(root, "server/runtime/sqlite-database.ts"),
		migrate: join(root, "server/runtime/migrate.ts"),
	},
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	external: ["better-sqlite3", "drizzle-orm", "drizzle-orm/*", "postal-mime"],
	logLevel: "silent",
});

const load = (name) => import(pathToFileURL(join(outDir, `${name}.mjs`)).href);
const { runGmailSyncChunk, processGmailQueueMessage, queueGmailPush, claimGmailSync, isGmailQueueMessage } = await load("sync");
const { resolveMailboxOutboundProvider } = await load("outbound");
const { SqliteDatabase } = await load("database");
const { applyMigrations } = await load("migrate");

const pair = await crypto.subtle.generateKey(
	{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
	true,
	["sign", "verify"],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const serviceAccount = JSON.stringify({
	type: "service_account",
	client_email: "sync@test.iam.gserviceaccount.com",
	private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n`,
});

function rawMessage(id, subject, from = "Cliente <cliente@example.com>") {
	return Buffer.from([
		`From: ${from}`,
		"To: Ana <ana@luwei.com.br>",
		`Subject: ${subject}`,
		`Message-ID: <${id}@example.com>`,
		"Date: Tue, 24 Nov 2026 10:00:00 +0000",
		"",
		`Corpo de ${subject}`,
	].join("\r\n")).toString("base64url");
}

/** An in-memory Gmail mailbox behind the REST paths the connector calls. */
function fakeGmail() {
	const state = {
		historyId: "500",
		messages: new Map([
			["g1", { labelIds: ["INBOX", "UNREAD"], raw: rawMessage("g1", "Pedido") }],
			["g2", { labelIds: ["Label_7"], raw: rawMessage("g2", "Contrato") }],
			["g3", { labelIds: ["SENT"], raw: rawMessage("g3", "Resposta", "Ana <ana@luwei.com.br>") }],
			["g4", { labelIds: ["DRAFT"], raw: rawMessage("g4", "Rascunho") }],
		]),
		history: null,
		/** Gmail id -> how many more fetches answer 500 (Infinity: always). */
		failures: new Map(),
		calls: [],
	};
	const fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		state.calls.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
		if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "token", expires_in: 3600 });
		const path = url.pathname.replace("/gmail/v1/users/me", "");
		if (path === "/profile") return Response.json({ emailAddress: "ana@luwei.com.br", historyId: state.historyId });
		if (path === "/labels") return Response.json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_7", name: "Contratos", type: "user" }, { id: "Label_8", name: "Clientes", type: "user" }] });
		if (path === "/messages") {
			// `before:<seconds>` leaves out messages Gmail received at or after that moment.
			const before = Number((url.searchParams.get("q") ?? "").match(/before:(\d+)/)?.[1] ?? Infinity);
			const ids = [...state.messages.keys()].filter((id) => (state.messages.get(id).receivedAt ?? 0) < before);
			const start = Number(url.searchParams.get("pageToken") ?? 0);
			const size = 2;
			const page = ids.slice(start, start + size).map((id) => ({ id, threadId: `t-${id}` }));
			return Response.json({ messages: page, ...(start + size < ids.length ? { nextPageToken: String(start + size) } : {}) });
		}
		if (path === "/history") {
			if (state.history === "expired") return Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 });
			return Response.json(state.history ?? { historyId: state.historyId });
		}
		const match = path.match(/^\/messages\/([^/]+)(?:\/(modify|trash|untrash))?$/);
		const failing = match && state.failures.get(match[1]);
		if (failing) {
			state.failures.set(match[1], failing - 1);
			return Response.json({ error: { code: 500, message: "Backend Error" } }, { status: 500 });
		}
		const message = match && state.messages.get(match[1]);
		if (!message) return Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 });
		if (match[2] === "modify") {
			const body = JSON.parse(init.body);
			message.labelIds = [...message.labelIds.filter((label) => !body.removeLabelIds.includes(label)), ...body.addLabelIds];
		} else if (match[2] === "trash") {
			message.labelIds = [...message.labelIds.filter((label) => label !== "INBOX"), "TRASH"];
		}
		const format = url.searchParams.get("format");
		return Response.json({ id: match[1], threadId: `t-${match[1]}`, labelIds: message.labelIds, ...(format === "raw" ? { raw: message.raw } : {}) });
	};
	return { state, fetch };
}

async function setup(t) {
	const database = new SqliteDatabase(join(outDir, `gmail-${Math.random().toString(36).slice(2)}.sqlite`));
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = Math.floor(Date.now() / 1000);
	database.db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'ana@luwei.com.br', 'Ana', 'x', ?)").run(now);
	database.db.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, created_at) VALUES ('d1', 'u1', 'luwei.com.br', 'zone', ?)").run(now);
	database.db.prepare("INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mb1', 'u1', 'd1', 'ana', ?)").run(now);
	database.db.prepare("INSERT INTO gmail_links (id, mailbox_id, google_email, status, sync_cursor, created_at, updated_at) VALUES ('gl1', 'mb1', 'ana@luwei.com.br', 'syncing', ?, ?, ?)")
		.run(JSON.stringify({ phase: "initial", startHistoryId: "500" }), now, now);
	const queue = [];
	const objects = new Map();
	const notifications = [];
	const env = {
		DB: database,
		REALTIME: {
			getByName: (userId) => ({
				fetch: async (_url, init) => {
					notifications.push({ userId, ...JSON.parse(init.body) });
					return new Response(null, { status: 204 });
				},
			}),
		},
		GOOGLE_SERVICE_ACCOUNT_JSON: serviceAccount,
		OUTBOUND_QUEUE: { send: async (message) => queue.push(message) },
		BUCKET: { put: async (key, value) => objects.set(key, value), delete: async (key) => objects.delete(key) },
	};
	const gmail = fakeGmail();
	const originalFetch = globalThis.fetch;
	globalThis.fetch = gmail.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	/** Runs queued messages the way the queue consumer would, until the chain stops. */
	const drain = async () => {
		for (let step = 0; queue.length && step < 50; step += 1) {
			const message = queue.shift();
			assert.ok(isGmailQueueMessage(message));
			await processGmailQueueMessage(env, message);
		}
	};
	const link = () => database.db.prepare("SELECT * FROM gmail_links WHERE id = 'gl1'").get();
	/** The stored position without the queue step token. */
	const cursor = () => {
		const position = JSON.parse(link().sync_cursor);
		delete position.step;
		delete position.claimed;
		return position;
	};
	const rows = () => database.db.prepare("SELECT gmail_message_id, gmail_thread_id, status, direction, read, starred, folder_id, subject FROM messages ORDER BY gmail_message_id").all();
	return { database, env, gmail, queue, drain, link, cursor, rows, objects, notifications };
}

test("the initial import pages through recent mail, maps labels and then follows history", async (t) => {
	const { env, gmail, queue, drain, link, cursor, rows, database } = await setup(t);
	await runGmailSyncChunk(env, "gl1");
	assert.deepEqual(cursor(), { phase: "initial", startHistoryId: "500", pageToken: "2", imported: 2 });
	assert.equal(queue.length, 1);
	await drain();

	const stored = rows();
	assert.deepEqual(stored.map((row) => [row.gmail_message_id, row.status, row.direction, row.read]), [
		["g1", "received", "inbound", 0],
		["g2", "archived", "inbound", 1],
		["g3", "sent", "outbound", 1],
	]);
	assert.equal(stored[0].gmail_thread_id, "t-g1");
	const folder = database.db.prepare("SELECT id, name FROM folders WHERE mailbox_id = 'mb1'").get();
	assert.equal(folder.name, "Contratos");
	assert.equal(stored[1].folder_id, folder.id);
	assert.equal(link().status, "active");
	assert.equal(link().history_id, "500");
	assert.ok(link().last_sync_at);

	// Running again finds nothing new and never duplicates.
	const step = await claimGmailSync(env, "gl1");
	assert.match(step, /^gss_/);
	assert.equal(await claimGmailSync(env, "gl1"), null, "a running sync is not claimed twice");
	queue.push({ kind: "gmail.sync", linkId: "gl1", step });
	await drain();
	assert.equal(rows().length, 3);
	assert.ok(gmail.state.calls.some((call) => call.startsWith("GET /gmail/v1/users/me/history?startHistoryId=500")));
});

test("history adds new mail, applies label changes and survives an expired history id", async (t) => {
	const { env, gmail, queue, drain, link, cursor, rows, database } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();

	gmail.state.messages.set("g5", { labelIds: ["INBOX", "UNREAD", "STARRED"], raw: rawMessage("g5", "Novo") });
	gmail.state.messages.get("g1").labelIds = ["TRASH"];
	gmail.state.history = {
		history: [
			{ id: "501", messagesAdded: [{ message: { id: "g5" } }] },
			{ id: "502", labelsAdded: [{ message: { id: "g1" }, labelIds: ["TRASH"] }] },
		],
		historyId: "502",
	};
	queue.push({ kind: "gmail.sync", linkId: "gl1", step: await claimGmailSync(env, "gl1") });
	await drain();
	const byId = Object.fromEntries(rows().map((row) => [row.gmail_message_id, row]));
	assert.equal(byId.g5.status, "received");
	assert.equal(byId.g5.starred, 1);
	assert.equal(byId.g1.status, "trash");
	assert.equal(link().history_id, "502");

	gmail.state.history = "expired";
	gmail.state.historyId = "900";
	await runGmailSyncChunk(env, "gl1", await claimGmailSync(env, "gl1"));
	// The first chunk after the 404 restarts the recent-mail listing from the profile's history id.
	const restarted = cursor();
	assert.equal(typeof restarted.startedAt, "number", "the restarted listing is bounded to the restart time");
	assert.deepEqual({ ...restarted, startedAt: undefined }, { phase: "initial", startHistoryId: "900", startedAt: undefined });
	gmail.state.history = null;
	await drain();
	assert.equal(link().status, "active");
	assert.equal(link().history_id, "900");
	assert.equal(database.db.prepare("SELECT count(*) AS n FROM messages").get().n, 4);
});

test("an auth failure marks the link as failed and keeps the cursor for the next run", async (t) => {
	const { env, link, database } = await setup(t);
	// Another address, so no access token is cached for it yet.
	database.db.prepare("UPDATE gmail_links SET google_email = 'bia@luwei.com.br'").run();
	globalThis.fetch = async (input) => String(input).includes("oauth2")
		? Response.json({ error: "unauthorized_client" }, { status: 401 })
		: Response.json({});
	await runGmailSyncChunk(env, "gl1");
	assert.equal(link().status, "error");
	assert.match(link().last_error, /domain-wide delegation/);
	assert.deepEqual(JSON.parse(link().sync_cursor), { phase: "initial", startHistoryId: "500" });
});

test("local read, trash and archive changes are pushed back to Gmail through the queue", async (t) => {
	const { env, gmail, queue, drain, database } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const id = (gmailId) => database.db.prepare("SELECT id FROM messages WHERE gmail_message_id = ?").get(gmailId).id;
	database.db.prepare("UPDATE messages SET read = 1 WHERE id = ?").run(id("g1"));
	database.db.prepare("UPDATE messages SET status = 'trash' WHERE id = ?").run(id("g3"));
	database.db.prepare("UPDATE messages SET status = 'received', folder_id = NULL WHERE id = ?").run(id("g2"));
	await queueGmailPush(env, [id("g1"), id("g2"), id("g3"), "not-linked"]);
	assert.deepEqual(queue.map((message) => [message.kind, message.mailboxId, message.messageIds.length]), [["gmail.push", "mb1", 3]]);
	await drain();
	assert.deepEqual(gmail.state.messages.get("g1").labelIds, ["INBOX"]);
	assert.ok(gmail.state.messages.get("g2").labelIds.includes("INBOX"));
	assert.ok(gmail.state.messages.get("g3").labelIds.includes("TRASH"));
	assert.ok(gmail.state.calls.some((call) => call === "POST /gmail/v1/users/me/messages/g3/trash"));
});

test("only a mailbox linked to Google sends through Gmail, joining the replied thread", async (t) => {
	const { env, queue, drain, database } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const domainProvider = async () => ({ provider: "resend", apiKey: "re_test" });
	const provider = await resolveMailboxOutboundProvider(env, { mailboxId: "mb1", from: "ana@luwei.com.br", inReplyTo: "<g1@example.com>" }, domainProvider);
	assert.deepEqual(provider, { provider: "gmail", googleEmail: "ana@luwei.com.br", threadId: "t-g1" });
	database.db.prepare("DELETE FROM gmail_links").run();
	assert.deepEqual(await resolveMailboxOutboundProvider(env, { mailboxId: "mb1", from: "ana@luwei.com.br" }, domainProvider), { provider: "resend", apiKey: "re_test" });
	// Without links no push is queued.
	await queueGmailPush(env, [database.db.prepare("SELECT id FROM messages LIMIT 1").get().id]);
	assert.equal(queue.length, 0);
});

const rawFetches = (gmail, id) => gmail.state.calls.filter((call) => call.startsWith(`GET /gmail/v1/users/me/messages/${id ?? ""}`) && call.includes("format=raw")).length;

test("a duplicated or redelivered sync message runs its step only once", async (t) => {
	const { env, gmail, queue, drain, link, rows, database } = await setup(t);
	// Two deliveries of the same message at once: one claims the step, the other does nothing.
	const first = { kind: "gmail.sync", linkId: "gl1" };
	await Promise.all([processGmailQueueMessage(env, first), processGmailQueueMessage(env, first)]);
	assert.equal(queue.length, 1, "a single next step is queued");
	assert.equal(gmail.state.calls.filter((call) => call.startsWith("GET /gmail/v1/users/me/messages?")).length, 1);
	assert.equal(rawFetches(gmail), 2);

	const second = queue.shift();
	assert.match(second.step, /^gss_/);
	await processGmailQueueMessage(env, second);
	const calls = gmail.state.calls.length;
	// The same step delivered again after it ran, and the older message, find another step.
	await processGmailQueueMessage(env, second);
	await processGmailQueueMessage(env, first);
	assert.equal(gmail.state.calls.length, calls);
	await drain();
	assert.equal(rows().length, 3);
	assert.equal(link().status, "active");

	// A step that died after claiming holds the cursor until the cron takes the chain over;
	// the takeover issues a new step, so the dead step's redelivery is ignored.
	const step = await claimGmailSync(env, "gl1");
	await processGmailQueueMessage(env, { kind: "gmail.sync", linkId: "gl1", step: "gss_other" });
	assert.equal(JSON.parse(link().sync_cursor).claimed, undefined, "a foreign step does not claim");
	database.db.prepare("UPDATE gmail_links SET sync_cursor = ? WHERE id = 'gl1'").run(JSON.stringify({ phase: "incremental", step, claimed: true }));
	queue.length = 0;
	assert.equal(await claimGmailSync(env, "gl1"), null, "a fresh claim is not taken over");
	database.db.prepare("UPDATE gmail_links SET updated_at = updated_at - 3600").run();
	const takeover = await claimGmailSync(env, "gl1");
	assert.ok(takeover && takeover !== step);
	await processGmailQueueMessage(env, { kind: "gmail.sync", linkId: "gl1", step });
	assert.equal(link().status, "syncing");
	await processGmailQueueMessage(env, { kind: "gmail.sync", linkId: "gl1", step: takeover });
	assert.equal(link().status, "active");
});

test("new inbound mail from history is announced like delivered mail; the initial load and sent copies are not", async (t) => {
	const { env, gmail, queue, drain, database, notifications } = await setup(t);
	database.db.prepare("INSERT INTO webhooks (id, user_id, url, secret, events, enabled, max_attempts, created_at) VALUES ('wh1', 'u1', 'https://hooks.example.com/mail', 'segredo', '[\"message.inbound\"]', 1, 1, ?)")
		.run(Math.floor(Date.now() / 1000));
	const deliveries = () => database.db.prepare("SELECT event_type, payload FROM webhook_deliveries").all();
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	assert.equal(notifications.length, 0, "the 30-day load is not new mail");
	assert.equal(deliveries().length, 0);

	gmail.state.messages.set("g5", { labelIds: ["INBOX", "UNREAD"], raw: rawMessage("g5", "Novo") });
	gmail.state.messages.set("g6", { labelIds: ["SENT"], raw: rawMessage("g6", "Enviado", "Ana <ana@luwei.com.br>") });
	gmail.state.messages.set("g7", { labelIds: ["SPAM"], raw: rawMessage("g7", "Promoção") });
	gmail.state.history = {
		history: [{ id: "501", messagesAdded: [{ message: { id: "g5" } }, { message: { id: "g6" } }, { message: { id: "g7" } }] }],
		historyId: "503",
	};
	queue.push({ kind: "gmail.sync", linkId: "gl1", step: await claimGmailSync(env, "gl1") });
	await drain();
	const g5 = database.db.prepare("SELECT id FROM messages WHERE gmail_message_id = 'g5'").get();
	assert.deepEqual(notifications.map((item) => [item.userId, item.type, item.messageId, item.subject]), [["u1", "new_message", g5.id, "Novo"]]);
	const sent = deliveries();
	assert.equal(sent.length, 1);
	assert.equal(sent[0].event_type, "message.inbound");
	assert.equal(JSON.parse(sent[0].payload).data.messageId, g5.id);
	assert.equal(JSON.parse(sent[0].payload).data.subject, "Novo");
});

test("mail that arrives while the initial listing runs is left to history and announced", async (t) => {
	const { env, gmail, queue, drain, database, notifications } = await setup(t);
	const linkedAt = Math.floor(Date.now() / 1000);
	database.db.prepare("UPDATE gmail_links SET sync_cursor = ? WHERE id = 'gl1'").run(JSON.stringify({ phase: "initial", startHistoryId: "500", startedAt: linkedAt }));
	// Received after the link: Gmail has it already when the listing runs, but it is new mail.
	gmail.state.messages.set("g5", { labelIds: ["INBOX", "UNREAD"], raw: rawMessage("g5", "Chegou agora"), receivedAt: linkedAt + 5 });
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	assert.ok(gmail.state.calls.some((call) => call.includes(`before%3A${linkedAt}`)), "the listing is bounded to link time");
	assert.equal(database.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE gmail_message_id = 'g5'").get().n, 0);
	assert.equal(notifications.length, 0);

	gmail.state.history = { history: [{ id: "501", messagesAdded: [{ message: { id: "g5" } }] }], historyId: "502" };
	queue.push({ kind: "gmail.sync", linkId: "gl1", step: await claimGmailSync(env, "gl1") });
	await drain();
	const g5 = database.db.prepare("SELECT id FROM messages WHERE gmail_message_id = 'g5'").get();
	assert.deepEqual(notifications.map((item) => [item.messageId, item.subject]), [[g5.id, "Chegou agora"]]);
});

test("adopting Gmail's placement also sets the direction of an existing copy", async (t) => {
	const { queue, drain, database } = await setup(t);
	database.db.prepare(`INSERT INTO messages (id, user_id, mailbox_id, direction, provider_message_id, from_addr, to_addr, subject, status, read, starred, created_at)
		VALUES ('m-out', 'u1', 'mb1', 'outbound', '<g1@example.com>', 'cliente@example.com', 'ana@luwei.com.br', 'Pedido', 'archived', 1, 0, ?)`).run(Math.floor(Date.now() / 1000));
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const row = database.db.prepare("SELECT gmail_message_id, status, direction FROM messages WHERE id = 'm-out'").get();
	assert.deepEqual({ ...row }, { gmail_message_id: "g1", status: "received", direction: "inbound" });
});

test("a message Gmail fails to return keeps the history position until it is stored or given up", async (t) => {
	const { env, gmail, queue, drain, link, cursor, database } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();

	gmail.state.messages.set("g5", { labelIds: ["INBOX"], raw: rawMessage("g5", "Instável") });
	gmail.state.failures.set("g5", 1);
	gmail.state.history = { history: [{ id: "501", messagesAdded: [{ message: { id: "g5" } }] }], historyId: "503" };
	await runGmailSyncChunk(env, "gl1", await claimGmailSync(env, "gl1"));
	assert.equal(link().history_id, "500", "the history id does not move past a failed message");
	assert.deepEqual(cursor(), { phase: "incremental", endHistoryId: "503", work: { added: ["g5"], relabeled: [], deleted: [], attempts: { g5: 1 } } });
	assert.match(link().last_error, /g5: Gmail API: Backend Error/);
	assert.equal(queue.length, 1, "the retry is queued");
	await drain();
	assert.equal(database.db.prepare("SELECT count(*) AS n FROM messages WHERE gmail_message_id = 'g5'").get().n, 1);
	assert.equal(link().history_id, "503");
	assert.equal(link().status, "active");
	assert.equal(link().last_error, null);

	// A message that never comes back is retried a bounded number of times, then skipped.
	gmail.state.messages.set("g6", { labelIds: ["INBOX"], raw: rawMessage("g6", "Quebrada") });
	gmail.state.failures.set("g6", Infinity);
	gmail.state.history = { history: [{ id: "504", messagesAdded: [{ message: { id: "g6" } }] }], historyId: "504" };
	queue.push({ kind: "gmail.sync", linkId: "gl1", step: await claimGmailSync(env, "gl1") });
	await drain();
	assert.equal(rawFetches(gmail, "g6"), 5);
	assert.equal(link().status, "active");
	assert.equal(link().history_id, "504");
	assert.match(link().last_error, /g6: skipped after repeated failures/);
	assert.equal(database.db.prepare("SELECT count(*) AS n FROM messages WHERE gmail_message_id = 'g6'").get().n, 0);
});

test("a history page with many ids is worked through in bounded steps", async (t) => {
	const { env, gmail, queue, link, rows } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	while (queue.length) await processGmailQueueMessage(env, queue.shift());

	const added = [];
	for (let index = 0; index < 45; index += 1) {
		const id = `b${String(index).padStart(2, "0")}`;
		gmail.state.messages.set(id, { labelIds: ["INBOX"], raw: rawMessage(id, `Lote ${index}`) });
		added.push({ message: { id } });
	}
	// One history record can carry any number of messages.
	gmail.state.history = { history: [{ id: "501", messagesAdded: added }], historyId: "560" };
	const historyCalls = () => gmail.state.calls.filter((call) => call.startsWith("GET /gmail/v1/users/me/history")).length;
	const historyBefore = historyCalls();
	queue.push({ kind: "gmail.sync", linkId: "gl1", step: await claimGmailSync(env, "gl1") });
	const perStep = [];
	while (queue.length) {
		const before = rawFetches(gmail);
		await processGmailQueueMessage(env, queue.shift());
		perStep.push(rawFetches(gmail) - before);
		if (queue.length) assert.equal(link().history_id, "500", "the position moves only after the whole page");
	}
	assert.deepEqual(perStep, [20, 20, 5]);
	assert.equal(historyCalls() - historyBefore, 1, "the page is read once, its ids are kept in the cursor");
	assert.equal(link().history_id, "560");
	assert.equal(link().status, "active");
	assert.equal(rows().length, 48);
});

test("a message already in the mailbox takes Gmail's placement when it is linked", async (t) => {
	const { gmail, queue, drain, rows, database } = await setup(t);
	database.db.prepare(`INSERT INTO messages (id, user_id, mailbox_id, direction, provider_message_id, from_addr, to_addr, subject, status, read, starred, created_at)
		VALUES ('m-local', 'u1', 'mb1', 'inbound', '<g2@example.com>', 'cliente@example.com', 'ana@luwei.com.br', 'Contrato', 'received', 0, 0, ?)`).run(Math.floor(Date.now() / 1000));
	gmail.state.messages.get("g2").labelIds = ["Label_7", "STARRED"];
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const local = database.db.prepare("SELECT id, gmail_message_id, gmail_thread_id, status, read, starred, folder_id FROM messages WHERE provider_message_id = '<g2@example.com>'").all();
	assert.equal(local.length, 1, "the existing copy is linked, not duplicated");
	const folder = database.db.prepare("SELECT id FROM folders WHERE name = 'Contratos'").get();
	assert.deepEqual(local[0], { id: "m-local", gmail_message_id: "g2", gmail_thread_id: "t-g2", status: "archived", read: 1, starred: 1, folder_id: folder.id });
	assert.equal(rows().length, 3);
});

test("moving a message to another folder moves its Gmail label, and archiving drops it", async (t) => {
	const { env, gmail, queue, drain, database } = await setup(t);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const g2 = database.db.prepare("SELECT id FROM messages WHERE gmail_message_id = 'g2'").get().id;
	database.db.prepare("INSERT INTO folders (id, user_id, mailbox_id, name, created_at) VALUES ('fld-clientes', 'u1', 'mb1', 'Clientes', ?)").run(Math.floor(Date.now() / 1000));
	database.db.prepare("UPDATE messages SET folder_id = 'fld-clientes' WHERE id = ?").run(g2);
	await queueGmailPush(env, [g2]);
	await drain();
	assert.deepEqual(gmail.state.messages.get("g2").labelIds, ["Label_8"]);

	database.db.prepare("UPDATE messages SET folder_id = NULL, status = 'archived' WHERE id = ?").run(g2);
	await queueGmailPush(env, [g2]);
	await drain();
	assert.deepEqual(gmail.state.messages.get("g2").labelIds, []);
});
