import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import PostalMime from "postal-mime";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-gmail-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

async function bundle(entry, outfile) {
	await build({
		entryPoints: [join(root, entry)],
		outfile: join(outDir, outfile),
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		logLevel: "silent",
		alias: { "@": join(root, "src") },
	});
	return import(pathToFileURL(join(outDir, outfile)).href);
}

const auth = await bundle("src/lib/gmail/auth-utils.ts", "auth.mjs");
const sync = await bundle("src/lib/gmail/sync-utils.ts", "sync.mjs");
const mime = await bundle("src/lib/gmail/mime-utils.ts", "mime.mjs");
const api = await bundle("src/lib/gmail/api.ts", "api.mjs");

async function testServiceAccount() {
	const pair = await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	);
	const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
	const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
	const json = JSON.stringify({
		type: "service_account",
		client_email: "mailflare@project.iam.gserviceaccount.com",
		private_key: pem,
		private_key_id: "key-1",
		token_uri: "https://oauth2.googleapis.com/token",
	});
	return { json, publicKey: pair.publicKey, account: auth.parseServiceAccount(json) };
}

const fixture = await testServiceAccount();

function decodeSegment(segment) {
	return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

test("the service account key is read and bad keys are explained", () => {
	assert.equal(fixture.account.clientEmail, "mailflare@project.iam.gserviceaccount.com");
	assert.equal(fixture.account.privateKeyId, "key-1");
	assert.throws(() => auth.parseServiceAccount(""), /not configured/);
	assert.throws(() => auth.parseServiceAccount("{"), /not valid JSON/);
	assert.throws(() => auth.parseServiceAccount(JSON.stringify({ type: "authorized_user" })), /not a service account/);
	assert.throws(() => auth.parseServiceAccount(JSON.stringify({ client_email: "a@b.c" })), /lacks/);
});

test("the JWT assertion is RS256, impersonates the user and verifies with the public key", async () => {
	const claims = auth.buildAssertionClaims(fixture.account, "ana@luwei.com.br", 1_800_000_000);
	assert.deepEqual(claims, {
		iss: "mailflare@project.iam.gserviceaccount.com",
		sub: "ana@luwei.com.br",
		scope: "https://www.googleapis.com/auth/gmail.modify",
		aud: "https://oauth2.googleapis.com/token",
		iat: 1_800_000_000,
		exp: 1_800_003_600,
	});
	const jwt = await auth.signRs256Jwt(claims, fixture.account.privateKey, fixture.account.privateKeyId);
	const [header, payload, signature] = jwt.split(".");
	assert.deepEqual(decodeSegment(header), { alg: "RS256", typ: "JWT", kid: "key-1" });
	assert.deepEqual(decodeSegment(payload), claims);
	const valid = await crypto.subtle.verify(
		"RSASSA-PKCS1-v1_5",
		fixture.publicKey,
		Buffer.from(signature, "base64url"),
		new TextEncoder().encode(`${header}.${payload}`),
	);
	assert.equal(valid, true);
});

test("access tokens are exchanged with a JWT bearer grant and cached per user", async () => {
	auth.clearGmailTokenCache();
	const calls = [];
	const fetch = async (url, init) => {
		calls.push({ url, body: new URLSearchParams(init.body) });
		return Response.json({ access_token: `token-${calls.length}`, expires_in: 3600 });
	};
	let now = 1_800_000_000_000;
	const options = { fetch, now: () => now };
	assert.equal(await auth.getGmailAccessToken(fixture.account, "ana@luwei.com.br", options), "token-1");
	assert.equal(await auth.getGmailAccessToken(fixture.account, "ANA@luwei.com.br", options), "token-1");
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://oauth2.googleapis.com/token");
	assert.equal(calls[0].body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
	assert.equal(decodeSegment(calls[0].body.get("assertion").split(".")[1]).sub, "ana@luwei.com.br");
	assert.equal(await auth.getGmailAccessToken(fixture.account, "bia@luwei.com.br", options), "token-2");
	now += 3600 * 1000;
	assert.equal(await auth.getGmailAccessToken(fixture.account, "ana@luwei.com.br", options), "token-3");
});

test("token refusals point at the delegation setup", async () => {
	auth.clearGmailTokenCache();
	const fetch = async () => Response.json({ error: "unauthorized_client", error_description: "Client is unauthorized" }, { status: 401 });
	await assert.rejects(auth.getGmailAccessToken(fixture.account, "ana@luwei.com.br", { fetch }), /domain-wide delegation/);
});

test("Gmail labels map to the local status, read and star state", () => {
	const folders = new Map([["Label_1", "Clientes"], ["Label_2", "Arquivo"]]);
	assert.deepEqual(sync.mapGmailLabels(["INBOX", "UNREAD", "CATEGORY_PERSONAL"], folders), {
		skip: false, direction: "inbound", status: "received", read: false, starred: false, folderName: null,
	});
	assert.equal(sync.mapGmailLabels(["INBOX"]).read, true);
	assert.equal(sync.mapGmailLabels(["INBOX", "STARRED"]).starred, true);
	assert.equal(sync.mapGmailLabels(["TRASH", "INBOX"]).status, "trash");
	assert.equal(sync.mapGmailLabels(["SPAM", "UNREAD"]).status, "spam");
	assert.deepEqual(
		[sync.mapGmailLabels(["SENT"]).status, sync.mapGmailLabels(["SENT"]).direction],
		["sent", "outbound"],
	);
	// A message to oneself is both sent and in the inbox: it is shown as received.
	assert.equal(sync.mapGmailLabels(["SENT", "INBOX"]).direction, "inbound");
	assert.equal(sync.mapGmailLabels([]).status, "archived");
	// User labels become folders only outside the inbox; the first name in order wins.
	assert.equal(sync.mapGmailLabels(["Label_1", "Label_2"], folders).folderName, "Arquivo");
	assert.equal(sync.mapGmailLabels(["INBOX", "Label_1"], folders).folderName, null);
	assert.equal(sync.mapGmailLabels(["DRAFT"]).skip, true);
	assert.deepEqual([...sync.userLabelMap([{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_1", name: "Clientes", type: "user" }])], [["Label_1", "Clientes"]]);
});

test("a history page becomes fetches, relabels and deletions", () => {
	const changes = sync.collectHistoryChanges([
		{ id: "10", messagesAdded: [{ message: { id: "a", labelIds: ["INBOX", "UNREAD"] } }] },
		{ id: "11", labelsRemoved: [{ message: { id: "a" }, labelIds: ["UNREAD"] }, { message: { id: "old" }, labelIds: ["UNREAD"] }] },
		{ id: "12", messagesAdded: [{ message: { id: "b" } }, { message: { id: "draft", labelIds: ["DRAFT"] } }] },
		{ id: "13", messagesDeleted: [{ message: { id: "b" } }, { message: { id: "gone" } }] },
		{ id: "14", labelsAdded: [{ message: { id: "gone" }, labelIds: ["TRASH"] }] },
	]);
	assert.deepEqual(changes, { added: ["a"], relabeled: ["old"], deleted: ["gone"] });
	assert.deepEqual(sync.collectHistoryChanges(undefined), { added: [], relabeled: [], deleted: [] });
});

test("history paging keeps the start until the last page and resumes from the saved token", async () => {
	const pages = {
		"": { history: [{ id: "101", messagesAdded: [{ message: { id: "m1" } }] }], nextPageToken: "p2", historyId: "150" },
		p2: { history: [{ id: "120", messagesAdded: [{ message: { id: "m2" } }] }], historyId: "150" },
	};
	const requests = [];
	const fetch = async (url) => {
		if (new URL(url).host === "oauth2.googleapis.com") return Response.json({ access_token: "t", expires_in: 3600 });
		const parsed = new URL(url);
		requests.push(parsed);
		return Response.json(pages[parsed.searchParams.get("pageToken") ?? ""]);
	};
	auth.clearGmailTokenCache();
	const client = new api.GmailClient(fixture.account, "ana@luwei.com.br", { fetch });

	let historyId = "100";
	let cursor = { phase: "incremental" };
	const seen = [];
	for (let step = 0; step < 5; step += 1) {
		const page = await client.listHistory({ startHistoryId: historyId, pageToken: cursor.pageToken, maxResults: sync.GMAIL_HISTORY_PAGE_SIZE });
		seen.push(...sync.collectHistoryChanges(page.history).added);
		const next = sync.advanceHistoryCursor(historyId, page);
		// The cursor survives a restart as JSON.
		cursor = sync.parseSyncCursor(JSON.stringify(next.cursor));
		if (step === 0) assert.deepEqual({ historyId: next.historyId, cursor }, { historyId: "100", cursor: { phase: "incremental", pageToken: "p2" } });
		historyId = next.historyId;
		if (next.done) break;
	}
	assert.deepEqual(seen, ["m1", "m2"]);
	assert.equal(historyId, "150");
	assert.deepEqual(cursor, { phase: "incremental" });
	assert.equal(requests.length, 2);
	assert.equal(requests[0].pathname, "/gmail/v1/users/me/history");
	assert.equal(requests[0].searchParams.get("startHistoryId"), "100");
	assert.deepEqual(requests[0].searchParams.getAll("historyTypes"), ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]);
	assert.equal(requests[1].searchParams.get("startHistoryId"), "100");
});

test("an expired history id is recognised and restarts from recent mail", async () => {
	const fetch = async (url) => new URL(url).host === "oauth2.googleapis.com"
		? Response.json({ access_token: "t", expires_in: 3600 })
		: Response.json({ error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" } }, { status: 404 });
	auth.clearGmailTokenCache();
	const client = new api.GmailClient(fixture.account, "ana@luwei.com.br", { fetch });
	const error = await client.listHistory({ startHistoryId: "1", maxResults: 10 }).catch((caught) => caught);
	assert.equal(api.isHistoryExpiredError(error), true);
	assert.equal(api.isPermanentGmailError(error), true);
	assert.deepEqual(sync.restartCursor("999", 1_700_000_000_500), { phase: "initial", startHistoryId: "999", startedAt: 1_700_000_000 });
	assert.equal(sync.initialSyncQuery(), "newer_than:30d");
	assert.equal(sync.initialSyncQuery(1_700_000_000), "newer_than:30d before:1700000000");
	assert.equal(sync.parseSyncCursor(JSON.stringify({ phase: "initial", startHistoryId: "1", startedAt: "x" })).startedAt, undefined);
	assert.equal(sync.parseSyncCursor("not json"), null);
	assert.equal(sync.parseSyncCursor(JSON.stringify({ phase: "initial" })), null);
});

test("local actions turn into the Gmail label changes that mirror them", () => {
	const plan = (labels, local, names) => sync.planGmailLabelChanges(labels, { status: "received", read: true, starred: false, folderName: null, ...local }, names);
	assert.deepEqual(plan(["INBOX", "UNREAD"], {}), { trash: false, untrash: false, addLabelIds: [], removeLabelIds: ["UNREAD"] });
	assert.deepEqual(plan(["INBOX"], { read: false, starred: true }), { trash: false, untrash: false, addLabelIds: ["UNREAD", "STARRED"], removeLabelIds: [] });
	assert.deepEqual(plan(["INBOX"], { status: "trash" }), { trash: true, untrash: false, addLabelIds: [], removeLabelIds: [] });
	assert.deepEqual(plan(["TRASH"], { status: "trash" }).trash, false);
	assert.deepEqual(plan(["TRASH"], {}), { trash: false, untrash: true, addLabelIds: ["INBOX"], removeLabelIds: [] });
	assert.deepEqual(plan(["INBOX"], { status: "archived" }), { trash: false, untrash: false, addLabelIds: [], removeLabelIds: ["INBOX"] });
	assert.deepEqual(plan(["INBOX"], { status: "spam" }), { trash: false, untrash: false, addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] });
	assert.deepEqual(plan(["SPAM"], {}), { trash: false, untrash: false, addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] });
	assert.deepEqual(plan(["INBOX"], { folderName: "Clientes" }, new Map([["Clientes", "Label_1"]])), { trash: false, untrash: false, addLabelIds: ["Label_1"], removeLabelIds: ["INBOX"] });
	// A local folder without a Gmail label of that name leaves the inbox alone.
	assert.equal(sync.isEmptyLabelPlan(plan(["INBOX"], { folderName: "Só aqui" })), true);
	assert.equal(sync.isEmptyLabelPlan(plan(["SENT"], { status: "sent" })), true);
});

test("a local folder is exclusive: moving or archiving takes the other user labels off", () => {
	const plan = (labels, local) => sync.planGmailLabelChanges(labels, { read: true, starred: false, folderName: null, ...local }, new Map([["A", "Label_1"], ["B", "Label_2"]]));
	// From folder A to folder B (the sync files a labelled message as archived in that folder).
	assert.deepEqual(plan(["Label_1"], { status: "archived", folderName: "B" }), { trash: false, untrash: false, addLabelIds: ["Label_2"], removeLabelIds: ["Label_1"] });
	assert.deepEqual(plan(["INBOX", "Label_1"], { status: "received", folderName: "B" }), { trash: false, untrash: false, addLabelIds: ["Label_2"], removeLabelIds: ["INBOX", "Label_1"] });
	// Archived out of every folder.
	assert.deepEqual(plan(["Label_1", "Label_2"], { status: "archived" }), { trash: false, untrash: false, addLabelIds: [], removeLabelIds: ["Label_1", "Label_2"] });
	// A local folder Gmail has no label for leaves the labels as they are.
	assert.deepEqual(plan(["Label_1"], { status: "archived", folderName: "Só aqui" }), { trash: false, untrash: false, addLabelIds: [], removeLabelIds: [] });
	// Labels the mapping does not know (system labels) are untouched.
	assert.deepEqual(plan(["Label_2", "IMPORTANT"], { status: "archived", folderName: "B" }).removeLabelIds, []);
});

test("the sync cursor keeps its step token apart and splits pending work into bounded slices", () => {
	const stored = sync.serializeSyncCursor({ phase: "incremental", pageToken: "p2" }, { step: "gss_1", claimed: true });
	assert.deepEqual(JSON.parse(stored), { phase: "incremental", pageToken: "p2", step: "gss_1", claimed: true });
	assert.deepEqual(sync.parseSyncCursor(stored), { phase: "incremental", pageToken: "p2" });
	assert.deepEqual(sync.parseSyncStep(stored), { step: "gss_1", claimed: true });
	assert.deepEqual(sync.parseSyncStep("{}"), {});
	assert.deepEqual(sync.parseSyncStep("not json"), {});
	assert.deepEqual(sync.parseSyncCursor(JSON.stringify({ phase: "incremental", work: { added: "x" } })), { phase: "incremental" });

	const ids = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
	const work = { added: ids("a", 15), relabeled: ids("r", 30), deleted: ids("d", 500) };
	const { slice, rest } = sync.takeSyncWorkSlice(work, 20, 450);
	assert.deepEqual([slice.added.length, slice.relabeled.length, slice.deleted.length], [15, 5, 450]);
	assert.deepEqual([rest.added.length, rest.relabeled.length, rest.deleted.length], [0, 25, 50]);
	assert.equal(sync.hasSyncWork(rest), true);
	assert.equal(sync.hasSyncWork({ added: [], relabeled: [], deleted: [] }), false);

	// Failed ids go to the back with their attempt counted; at the limit they are given up.
	const first = sync.settleSyncWork({ added: ["a2"], relabeled: [], deleted: [] }, { added: ["a1"], relabeled: ["r1"] }, 3);
	assert.deepEqual(first, { work: { added: ["a2", "a1"], relabeled: ["r1"], deleted: [], attempts: { a1: 1, r1: 1 } }, abandoned: [] });
	const second = sync.settleSyncWork({ added: [], relabeled: [], deleted: [], attempts: { a1: 2, r1: 1 } }, { added: ["a1"], relabeled: [] }, 3);
	assert.deepEqual(second, { work: null, abandoned: ["a1"] });
});

test("a mailbox linked to Google sends through Gmail, any other through its domain's provider", () => {
	assert.deepEqual(sync.chooseOutboundRoute({ googleEmail: "ana@luwei.com.br" }), { provider: "gmail", googleEmail: "ana@luwei.com.br" });
	assert.deepEqual(sync.chooseOutboundRoute(null), { provider: "domain" });
	assert.deepEqual(sync.chooseOutboundRoute(undefined), { provider: "domain" });
	assert.equal(sync.normalizeGoogleEmail("  Ana@Luwei.com.br "), "ana@luwei.com.br");
	assert.equal(sync.normalizeGoogleEmail("ana"), null);
	assert.deepEqual(sync.chunkIds([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test("the raw MIME parses back with every recipient, part and attachment", async () => {
	const raw = mime.buildRawMime({
		from: "Ana Sousa <ana@luwei.com.br>",
		to: ["João Silva <joao@example.com>", "maria@example.com"],
		cc: ["Equipe, Comercial <equipe@example.com>"],
		bcc: ["oculto@example.com"],
		subject: "Relatório de orçamento — novembro",
		text: "Olá, segue o relatório.",
		html: "<p>Olá, segue o <b>relatório</b>.<img src=\"cid:logo\"></p>",
		headers: { "In-Reply-To": "<orig@example.com>", References: "<orig@example.com>", "Message-ID": "<ignored@x>" },
		attachments: [
			{ filename: "orçamento.pdf", type: "application/pdf", content: new TextEncoder().encode("%PDF-1.4 test").buffer, disposition: "attachment" },
			{ filename: "logo.png", type: "image/png", content: new Uint8Array([137, 80, 78, 71]).buffer, disposition: "inline", contentId: "logo" },
		],
	}, { messageId: "<abc@luwei.com.br>", date: new Date("2026-11-28T12:00:00Z") });
	const text = new TextDecoder().decode(raw);
	assert.ok(text.includes("Bcc: oculto@example.com"));
	assert.ok(text.split("\r\n").every((line) => line.length <= 998));
	assert.equal(text.match(/^Message-ID:/gm).length, 1);
	const parsed = await PostalMime.parse(raw);
	assert.equal(parsed.subject, "Relatório de orçamento — novembro");
	assert.equal(parsed.messageId, "<abc@luwei.com.br>");
	assert.equal(parsed.inReplyTo, "<orig@example.com>");
	assert.deepEqual(parsed.from, { address: "ana@luwei.com.br", name: "Ana Sousa" });
	assert.deepEqual(parsed.to.map((entry) => [entry.name, entry.address]), [["João Silva", "joao@example.com"], ["", "maria@example.com"]]);
	assert.deepEqual(parsed.cc.map((entry) => [entry.name, entry.address]), [["Equipe, Comercial", "equipe@example.com"]]);
	assert.deepEqual(parsed.bcc.map((entry) => entry.address), ["oculto@example.com"]);
	assert.equal(parsed.text.trim(), "Olá, segue o relatório.");
	assert.ok(parsed.html.includes("<b>relatório</b>"));
	const pdf = parsed.attachments.find((attachment) => attachment.mimeType === "application/pdf");
	assert.equal(pdf.filename, "orçamento.pdf");
	assert.equal(pdf.disposition, "attachment");
	assert.equal(new TextDecoder().decode(pdf.content), "%PDF-1.4 test");
	const logo = parsed.attachments.find((attachment) => attachment.mimeType === "image/png");
	assert.equal(logo.contentId, "<logo>");
	assert.equal(logo.disposition, "inline");
});

test("messages.send uploads the MIME as multipart/related with the thread id first", async () => {
	let captured;
	const fetch = async (url, init) => {
		if (new URL(url).host === "oauth2.googleapis.com") return Response.json({ access_token: "t", expires_in: 3600 });
		captured = { url, init };
		return Response.json({ id: "18c1", threadId: "18b0", labelIds: ["SENT"] });
	};
	auth.clearGmailTokenCache();
	const client = new api.GmailClient(fixture.account, "ana@luwei.com.br", { fetch });
	const raw = new TextEncoder().encode("Subject: oi\r\n\r\ncorpo\r\n");
	const sent = await client.sendRawMessage(raw, "18b0");
	assert.deepEqual(sent, { id: "18c1", threadId: "18b0", labelIds: ["SENT"] });
	assert.equal(captured.url, "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart");
	assert.equal(captured.init.method, "POST");
	assert.equal(captured.init.headers.get("Authorization"), "Bearer t");
	const boundary = captured.init.headers.get("Content-Type").match(/^multipart\/related; boundary=(.+)$/)[1];
	const body = new TextDecoder().decode(captured.init.body);
	const parts = body.split(`--${boundary}`);
	assert.equal(parts.length, 4);
	assert.ok(parts[1].includes("Content-Type: application/json; charset=UTF-8\r\n\r\n{\"threadId\":\"18b0\"}"));
	assert.ok(parts[2].startsWith("\r\nContent-Type: message/rfc822\r\n\r\nSubject: oi\r\n\r\ncorpo\r\n"));
	assert.equal(parts[3], "--\r\n");
});

test("encodeAddress keeps the name/address split and stays linear on hostile input", () => {
	assert.equal(mime.encodeAddress("Ana Souza <ana@luwei.com.br>"), "Ana Souza <ana@luwei.com.br>");
	assert.equal(mime.encodeAddress('"Souza, Ana" <ana@luwei.com.br>'), '"Souza, Ana" <ana@luwei.com.br>');
	assert.equal(mime.encodeAddress("<ana@luwei.com.br>"), "<ana@luwei.com.br>");
	assert.equal(mime.encodeAddress("ana@luwei.com.br"), "ana@luwei.com.br");
	assert.match(mime.encodeAddress("João <joao@luweidev.com.br>"), /^=\?UTF-8\?B\?.+\?= <joao@luweidev\.com\.br>$/);
	const hostile = `a${" ".repeat(50_000)}<`;
	const started = performance.now();
	assert.equal(mime.encodeAddress(hostile), hostile.trim());
	assert.ok(performance.now() - started < 200, "encodeAddress must not backtrack on long whitespace");
});
