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
		calls: [],
	};
	const fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		state.calls.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
		if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "token", expires_in: 3600 });
		const path = url.pathname.replace("/gmail/v1/users/me", "");
		if (path === "/profile") return Response.json({ emailAddress: "ana@luwei.com.br", historyId: state.historyId });
		if (path === "/labels") return Response.json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_7", name: "Contratos", type: "user" }] });
		if (path === "/messages") {
			const ids = [...state.messages.keys()];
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
	const env = {
		DB: database,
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
	const rows = () => database.db.prepare("SELECT gmail_message_id, gmail_thread_id, status, direction, read, starred, folder_id, subject FROM messages ORDER BY gmail_message_id").all();
	return { database, env, gmail, queue, drain, link, rows, objects };
}

test("the initial import pages through recent mail, maps labels and then follows history", async (t) => {
	const { env, gmail, queue, drain, link, rows, database } = await setup(t);
	await runGmailSyncChunk(env, "gl1");
	assert.deepEqual(JSON.parse(link().sync_cursor), { phase: "initial", startHistoryId: "500", pageToken: "2", imported: 2 });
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
	assert.equal(await claimGmailSync(env, "gl1"), true);
	assert.equal(await claimGmailSync(env, "gl1"), false, "a running sync is not claimed twice");
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	assert.equal(rows().length, 3);
	assert.ok(gmail.state.calls.some((call) => call.startsWith("GET /gmail/v1/users/me/history?startHistoryId=500")));
});

test("history adds new mail, applies label changes and survives an expired history id", async (t) => {
	const { env, gmail, queue, drain, link, rows, database } = await setup(t);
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
	assert.equal(await claimGmailSync(env, "gl1"), true);
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
	await drain();
	const byId = Object.fromEntries(rows().map((row) => [row.gmail_message_id, row]));
	assert.equal(byId.g5.status, "received");
	assert.equal(byId.g5.starred, 1);
	assert.equal(byId.g1.status, "trash");
	assert.equal(link().history_id, "502");

	gmail.state.history = "expired";
	gmail.state.historyId = "900";
	assert.equal(await claimGmailSync(env, "gl1"), true);
	await runGmailSyncChunk(env, "gl1");
	// The first chunk after the 404 restarts the recent-mail listing from the profile's history id.
	assert.deepEqual(JSON.parse(link().sync_cursor), { phase: "initial", startHistoryId: "900" });
	gmail.state.history = null;
	queue.length = 0;
	queue.push({ kind: "gmail.sync", linkId: "gl1" });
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
