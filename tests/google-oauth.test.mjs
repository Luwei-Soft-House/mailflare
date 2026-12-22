import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-google-oauth-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		utils: join(root, "src/lib/gmail/oauth-utils.ts"),
		oauth: join(root, "src/lib/gmail/oauth.ts"),
		connect: join(root, "src/lib/gmail/oauth-connect.ts"),
		sync: join(root, "src/lib/gmail/sync.ts"),
		outbound: join(root, "src/lib/gmail/outbound.ts"),
		addresses: join(root, "src/lib/mailboxes/domain-addresses.ts"),
		db: join(root, "src/db/index.ts"),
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
const utils = await load("utils");
const { startGoogleOAuth, exchangeGoogleOAuthCode, isGoogleOAuthConfigured } = await load("oauth");
const { connectGoogleAccount, listGoogleAccounts, disconnectGoogleAccount, syncGoogleAccount } = await load("connect");
const { processGmailQueueMessage, runScheduledGmailSync } = await load("sync");
const { sendWithGmail } = await load("outbound");
const { getMailboxDomainAddresses } = await load("addresses");
const { getDb } = await load("db");
const { SqliteDatabase } = await load("database");
const { applyMigrations } = await load("migrate");

const KEY = "k".repeat(40);
const BROKER = "https://flow.test/functions/v1/produto-google";
const SCOPE = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify";
const tokens = (extra = {}) => ({ accessToken: "ya29.inicial", refreshToken: "1//refresh-da-pessoa", expiresInSeconds: 3600, scope: SCOPE, ...extra });

test("the state is signed, expires and only opens with the same key", async () => {
	const now = 1_800_000_000_000;
	const nonce = utils.newGoogleOAuthNonce();
	const sealed = await utils.sealGoogleOAuthState(KEY, { userId: "u1", nonce }, now);
	// The Flow broker and callback page accept exactly this shape.
	assert.match(sealed, /^[A-Za-z0-9_-]{16,512}\.[A-Za-z0-9_-]{16,128}$/);
	assert.deepEqual(await utils.openGoogleOAuthState(KEY, sealed, now + 1000), { userId: "u1", nonce });
	assert.equal(await utils.openGoogleOAuthState(KEY, sealed, now + utils.GOOGLE_OAUTH_STATE_SECONDS * 1000), null);
	assert.equal(await utils.openGoogleOAuthState("x".repeat(40), sealed, now), null);
	assert.equal(await utils.openGoogleOAuthState(undefined, sealed, now), null);
	const [payload, signature] = sealed.split(".");
	const forged = Buffer.from(JSON.stringify({ u: "u2", n: nonce, x: now + 60_000 })).toString("base64url");
	assert.equal(await utils.openGoogleOAuthState(KEY, `${forged}.${signature}`, now), null);
	assert.equal(await utils.openGoogleOAuthState(KEY, `${payload}.${signature}.x`, now), null);
	assert.equal(await utils.openGoogleOAuthState(KEY, null, now), null);
	assert.equal(utils.sameNonce(nonce, nonce), true);
	assert.equal(utils.sameNonce(nonce, utils.newGoogleOAuthNonce()), false);
	assert.equal(utils.sameNonce(nonce, undefined), false);
});

test("the refresh token is stored encrypted and only the same key reads it", async () => {
	const first = await utils.encryptRefreshToken(KEY, "1//segredo");
	const second = await utils.encryptRefreshToken(KEY, "1//segredo");
	assert.notEqual(first, second);
	assert.equal(first.includes("segredo"), false);
	assert.equal(await utils.decryptRefreshToken(KEY, first), "1//segredo");
	assert.equal(await utils.decryptRefreshToken("x".repeat(40), first), null);
	assert.equal(await utils.decryptRefreshToken(KEY, `${first.slice(0, -2)}AA`), null);
	assert.equal(await utils.decryptRefreshToken(KEY, "1//segredo"), null);
	assert.equal(await utils.decryptRefreshToken(KEY, null), null);
});

test("broker answers are read strictly", () => {
	assert.equal(utils.parseBrokerAuthorizeUrl({ status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } }), "https://accounts.google.com/o/oauth2/v2/auth?x=1");
	assert.equal(utils.parseBrokerAuthorizeUrl({ status: 200, body: { url: "https://evil.test/o/oauth2" } }), null);
	assert.equal(utils.parseBrokerAuthorizeUrl({ status: 401, body: null }), null);
	assert.equal(utils.parseBrokerAuthorizeUrl(null), null);
	assert.deepEqual(utils.parseBrokerTokens({ status: 200, body: { access_token: "a", refresh_token: "r", expires_in: 10, scope: "s" } }), { accessToken: "a", refreshToken: "r", expiresInSeconds: 10, scope: "s" });
	assert.equal(utils.parseBrokerTokens({ status: 200, body: { access_token: "a" } }), null);
	assert.equal(utils.parseBrokerTokens({ status: 409, body: null }), null);
	assert.deepEqual(utils.parseBrokerRefresh({ status: 200, body: { access_token: "a", expires_in: 5 } }), { accessToken: "a", expiresInSeconds: 5 });
	assert.equal(utils.parseBrokerRefresh({ status: 403, body: null }), "revoked");
	assert.equal(utils.parseBrokerRefresh({ status: 503, body: null }), "unavailable");
	assert.equal(utils.parseBrokerRefresh(null), "unavailable");
	assert.equal(utils.hasGmailScope(SCOPE), true);
	assert.equal(utils.hasGmailScope("https://www.googleapis.com/auth/gmail.send"), false);
	assert.deepEqual(utils.splitGoogleAddress(" Ana.Silva@Gmail.com "), { localPart: "ana.silva", hostname: "gmail.com" });
	assert.equal(utils.splitGoogleAddress("sem-arroba"), null);
	assert.equal(utils.splitGoogleAddress("a@b"), null);
});

/** Luwei Flow's `produto-google` and the Gmail REST paths, for one Google account. */
function fakeGoogle(googleEmail = "ana.pessoal@gmail.com") {
	const state = { googleEmail, broker: [], gmail: [], refresh: { status: 200, body: { access_token: "ya29.renovado", expires_in: 3600 } }, sent: [] };
	const fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		if (url.href === BROKER) {
			const body = JSON.parse(init.body);
			state.broker.push({ key: init.headers["x-luwei-produto-chave"], ...body });
			if (body.acao === "autorizar") return Response.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?state=luwei_mail:${body.estado}` });
			if (body.acao === "trocar") return body.codigo === "bom" ? Response.json({ access_token: "ya29.inicial", refresh_token: "1//refresh-da-pessoa", expires_in: 3600, scope: SCOPE }) : new Response(null, { status: 403 });
			if (body.acao === "renovar") return state.refresh.body ? Response.json(state.refresh.body, { status: state.refresh.status }) : new Response(null, { status: state.refresh.status });
			return new Response(null, { status: 400 });
		}
		assert.notEqual(url.hostname, "oauth2.googleapis.com", "an OAuth link must never ask Google for a service-account token");
		const authorization = new Headers(init.headers).get("Authorization");
		const path = url.pathname.replace(/^\/(upload\/)?gmail\/v1\/users\/me/, "");
		state.gmail.push({ path, authorization });
		if (path === "/profile") return Response.json({ emailAddress: state.googleEmail, historyId: "900" });
		if (path === "/labels") return Response.json({ labels: [{ id: "INBOX", name: "INBOX", type: "system" }] });
		if (path === "/messages") return Response.json({ messages: [] });
		if (path === "/history") return Response.json({ historyId: "900" });
		if (path === "/messages/send") {
			state.sent.push(authorization);
			return Response.json({ id: "enviada", threadId: "t-enviada" });
		}
		if (path === "/messages/enviada") return Response.json({ id: "enviada", payload: { headers: [{ name: "Message-ID", value: "<enviada@mail.gmail.com>" }] } });
		return Response.json({ error: { code: 404, message: "Not Found" } }, { status: 404 });
	};
	return { state, fetch };
}

async function setup(t, googleEmail) {
	const database = new SqliteDatabase(join(outDir, `oauth-${Math.random().toString(36).slice(2)}.sqlite`));
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = Math.floor(Date.now() / 1000);
	const db = database.db;
	db.prepare("INSERT INTO users (id, email, name, password_hash, role, is_primary_admin, created_at) VALUES ('admin', 'admin@luwei.com.br', 'Admin', 'x', 'admin', 1, ?)").run(now);
	db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u1', 'ana@luwei.com.br', 'Ana', 'x', ?)").run(now);
	db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('u2', 'bia@luwei.com.br', 'Bia', 'x', ?)").run(now);
	db.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('d1', 'admin', 'luwei.com.br', 'zone', 'active', 'cloudflare', ?)").run(now);
	db.prepare("INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('d2', 'admin', 'grupoluwei.com.br', 'zone2', 'active', 'cloudflare', ?)").run(now);
	db.prepare("INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mb1', 'u1', 'd1', 'ana', ?)").run(now);
	const queue = [];
	const env = {
		DB: database,
		REALTIME: { getByName: () => ({ fetch: async () => new Response(null, { status: 204 }) }) },
		LUWEI_FLOW_GOOGLE_URL: BROKER,
		LUWEI_FLOW_ACCESS_KEY: KEY,
		OUTBOUND_QUEUE: { send: async (message) => queue.push(message) },
		BUCKET: { put: async () => {}, delete: async () => {} },
	};
	const google = fakeGoogle(googleEmail);
	const originalFetch = globalThis.fetch;
	globalThis.fetch = google.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const drain = async () => {
		for (let step = 0; queue.length && step < 20; step += 1) await processGmailQueueMessage(env, queue.shift());
	};
	const all = (sql, ...args) => db.prepare(sql).all(...args);
	return { env, db, google: google.state, queue, drain, all };
}

test("starting asks the Flow for the consent address with a state bound to the person", async (t) => {
	const { env, google } = await setup(t);
	assert.equal(isGoogleOAuthConfigured(env), true);
	assert.equal(isGoogleOAuthConfigured({ ...env, LUWEI_FLOW_ACCESS_KEY: "curta" }), false);
	assert.equal(isGoogleOAuthConfigured({ ...env, LUWEI_FLOW_GOOGLE_URL: "http://flow.test/x" }), false);
	const started = await startGoogleOAuth(env, "u1");
	assert.equal(new URL(started.url).hostname, "accounts.google.com");
	assert.deepEqual({ key: google.broker[0].key, acao: google.broker[0].acao, produto: google.broker[0].produto }, { key: KEY, acao: "autorizar", produto: "luwei-mail" });
	assert.deepEqual(await utils.openGoogleOAuthState(KEY, google.broker[0].estado), { userId: "u1", nonce: started.nonce });
	assert.equal((await exchangeGoogleOAuthCode(env, "bom")).refreshToken, "1//refresh-da-pessoa");
	assert.equal(await exchangeGoogleOAuthCode(env, "ruim"), null);
});

test("connecting a Gmail account creates the person's own mailbox, synced with their grant", async (t) => {
	const { env, google, queue, drain, all } = await setup(t);
	const result = await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens());
	assert.equal(result.ok, true);
	assert.equal(result.link.googleEmail, "ana.pessoal@gmail.com");

	// The external domain neither receives nor sends, and belongs to the primary admin.
	assert.deepEqual(all("SELECT user_id, zone_id, status, sending_provider, receiving_provider, routing_enabled, dns_skipped FROM domains WHERE hostname = 'gmail.com'"), [
		{ user_id: "admin", zone_id: "manual", status: "pending", sending_provider: "none", receiving_provider: "none", routing_enabled: 0, dns_skipped: 1 },
	]);
	const [mailbox] = all("SELECT m.id, m.user_id, m.local_part, m.type, m.use_all_domains FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE d.hostname = 'gmail.com'");
	assert.deepEqual({ ...mailbox, id: undefined }, { id: undefined, user_id: "u1", local_part: "ana.pessoal", type: "personal", use_all_domains: 0 });
	assert.equal(result.link.mailboxId, mailbox.id);
	// A pending domain stays out of the "all domains" addresses of corporate mailboxes.
	assert.deepEqual(await getMailboxDomainAddresses(getDb(env), { id: "mb1", domainId: "d1", localPart: "ana", useAllDomains: true }), ["ana@luwei.com.br", "ana@grupoluwei.com.br"]);
	// Turning "all domains" on later never gives the external mailbox a corporate address.
	const [externalDomain] = all("SELECT id, routing_status FROM domains WHERE hostname = 'gmail.com'");
	assert.equal(externalDomain.routing_status, "external");
	assert.deepEqual(await getMailboxDomainAddresses(getDb(env), { id: mailbox.id, domainId: externalDomain.id, localPart: "ana.pessoal", useAllDomains: true }), ["ana.pessoal@gmail.com"]);
	// The corporate mailbox is untouched.
	assert.equal(all("SELECT COUNT(*) AS n FROM gmail_links WHERE mailbox_id = 'mb1'")[0].n, 0);

	const [stored] = all("SELECT link_id, refresh_token, scope FROM gmail_oauth_tokens");
	assert.equal(stored.link_id, result.link.id);
	assert.equal(stored.refresh_token.includes("refresh-da-pessoa"), false);
	assert.equal(await utils.decryptRefreshToken(KEY, stored.refresh_token), "1//refresh-da-pessoa");

	// The first sync runs with a token renewed through the Flow, never the service account.
	assert.equal(queue.length, 1);
	await drain();
	assert.deepEqual(all("SELECT status, last_error FROM gmail_links"), [{ status: "active", last_error: null }]);
	const renewals = google.broker.filter((call) => call.acao === "renovar");
	assert.deepEqual(renewals.map((call) => [call.key, call.refresh_token, call.produto]), [[KEY, "1//refresh-da-pessoa", "luwei-mail"]]);
	assert.ok(google.gmail.filter((call) => call.path !== "/profile").every((call) => call.authorization === "Bearer ya29.renovado"));

	// Sending from that mailbox uses the same grant.
	const sent = await sendWithGmail(env, { provider: "gmail", googleEmail: "ana.pessoal@gmail.com", threadId: null }, { from: "Ana <ana.pessoal@gmail.com>", to: ["x@example.com"], subject: "Oi", text: "Olá", html: "<p>Olá</p>" });
	assert.equal(sent.gmailMessageId, "enviada");
	assert.equal(google.sent.length, 1);

	// The scheduled sync runs without any service account configured.
	await runScheduledGmailSync(env, new Date(Date.now() + 10 * 60_000));
	assert.equal(queue.length, 1);

	const [account] = await listGoogleAccounts(env, "u1");
	assert.deepEqual([account.address, account.selfService], ["ana.pessoal@gmail.com", true]);
	assert.deepEqual(await listGoogleAccounts(env, "u2"), []);
});

test("reconnecting the same account replaces the credential and keeps one mailbox", async (t) => {
	const { env, all } = await setup(t);
	const first = await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens());
	const second = await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens({ refreshToken: "1//refresh-novo" }));
	assert.equal(second.ok, true);
	assert.equal(second.link.id, first.link.id);
	assert.equal(all("SELECT COUNT(*) AS n FROM mailboxes")[0].n, 2);
	assert.equal(await utils.decryptRefreshToken(KEY, all("SELECT refresh_token FROM gmail_oauth_tokens")[0].refresh_token), "1//refresh-novo");
});

test("an account or address of someone else is refused and nothing is created", async (t) => {
	const { env, all } = await setup(t);
	await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens());
	assert.deepEqual(await connectGoogleAccount(env, { id: "u2", name: "Bia" }, tokens()), { ok: false, reason: "taken" });
	assert.equal(all("SELECT COUNT(*) AS n FROM mailboxes WHERE user_id = 'u2'")[0].n, 0);
	assert.equal(all("SELECT COUNT(*) AS n FROM gmail_links")[0].n, 1);
});

test("an address on a domain hosted here never becomes a self-service mailbox", async (t) => {
	const hosted = await setup(t, "nova@luwei.com.br");
	assert.deepEqual(await connectGoogleAccount(hosted.env, { id: "u2", name: "Bia" }, tokens()), { ok: false, reason: "hosted" });
	assert.equal(hosted.all("SELECT COUNT(*) AS n FROM mailboxes")[0].n, 1);
	const own = await setup(t, "ana@luwei.com.br");
	assert.deepEqual(await connectGoogleAccount(own.env, { id: "u1", name: "Ana" }, tokens()), { ok: false, reason: "hosted" });
	assert.deepEqual(await connectGoogleAccount(own.env, { id: "u2", name: "Bia" }, tokens()), { ok: false, reason: "taken" });
	assert.equal(own.all("SELECT COUNT(*) AS n FROM gmail_links")[0].n, 0);
	assert.equal(own.all("SELECT COUNT(*) AS n FROM gmail_oauth_tokens")[0].n, 0);
});

test("a grant without Gmail access is refused before anything is stored", async (t) => {
	const { env, google, all } = await setup(t);
	assert.deepEqual(await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens({ scope: "https://www.googleapis.com/auth/gmail.send" })), { ok: false, reason: "scope" });
	assert.equal(google.gmail.length, 0);
	assert.equal(all("SELECT COUNT(*) AS n FROM domains")[0].n, 2);
});

test("access withdrawn at Google stops the sync with a message to connect again", async (t) => {
	const { env, google, drain, all } = await setup(t);
	await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens());
	google.refresh = { status: 403, body: null };
	await drain();
	const [link] = all("SELECT status, last_error FROM gmail_links");
	assert.equal(link.status, "error");
	assert.match(link.last_error, /connect the account again/);
});

test("only the owner syncs or disconnects, and disconnecting drops the credential", async (t) => {
	const { env, all } = await setup(t);
	const { link } = await connectGoogleAccount(env, { id: "u1", name: "Ana" }, tokens());
	assert.equal(await syncGoogleAccount(env, "u2", link.id), null);
	assert.equal(await disconnectGoogleAccount(env, "u2", link.id), false);
	assert.equal((await syncGoogleAccount(env, "u1", link.id)).id, link.id);
	assert.equal(await disconnectGoogleAccount(env, "u1", link.id), true);
	assert.equal(all("SELECT COUNT(*) AS n FROM gmail_links")[0].n, 0);
	assert.equal(all("SELECT COUNT(*) AS n FROM gmail_oauth_tokens")[0].n, 0);
	// The mailbox and whatever was copied stay.
	assert.equal(all("SELECT COUNT(*) AS n FROM mailboxes WHERE user_id = 'u1'")[0].n, 2);
});
