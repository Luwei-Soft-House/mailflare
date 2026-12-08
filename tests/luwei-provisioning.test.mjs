import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-provisioning-"));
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

const utils = await bundle("src/lib/provisioning/provisioning-utils.ts", "utils.mjs");
const directory = await bundle("src/lib/provisioning/google-directory.ts", "directory.mjs");
const auth = await bundle("src/lib/gmail/auth-utils.ts", "auth.mjs");

async function serviceAccount() {
	const pair = await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	);
	const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
	const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
	return JSON.stringify({ type: "service_account", client_email: "sa@p.iam.gserviceaccount.com", private_key: pem, private_key_id: "k1", token_uri: "https://oauth2.googleapis.com/token" });
}
const saJson = await serviceAccount();

test("o modo de provisionamento segue quem recebe o MX do domínio", () => {
	assert.equal(utils.domainProvisioningMode({ receivingProvider: "cloudflare" }, false), "native");
	assert.equal(utils.domainProvisioningMode({ receivingProvider: "resend" }, true), "native");
	assert.equal(utils.domainProvisioningMode({ receivingProvider: "none" }, true), "google_workspace");
	assert.equal(utils.domainProvisioningMode({ receivingProvider: "none" }, false), "unavailable");
	assert.equal(utils.domainProvisioningMode({ receivingProvider: null }, true), "google_workspace");
});

test("endereços são normalizados e recusados quando inválidos", () => {
	assert.equal(utils.normalizeAddress("  Ana.Silva@Luwei.com.BR "), "ana.silva@luwei.com.br");
	assert.equal(utils.normalizeAddress("sem-arroba"), null);
	assert.equal(utils.normalizeAddress("@luwei.com.br"), null);
	assert.equal(utils.normalizeAddress("ana@"), null);
	assert.equal(utils.normalizeAddress("ana silva@luwei.com.br"), null);
	assert.deepEqual(utils.splitAddress("ana@luwei.com.br"), { localPart: "ana", hostname: "luwei.com.br" });
});

test("nome completo vira nome e sobrenome para o Google", () => {
	assert.deepEqual(utils.splitPersonName("Lucas Sousa Aragão", "x"), { givenName: "Lucas", familyName: "Sousa Aragão" });
	assert.deepEqual(utils.splitPersonName("Lucas", "x"), { givenName: "Lucas", familyName: "Lucas" });
	assert.deepEqual(utils.splitPersonName("  ", "ana"), { givenName: "ana", familyName: "ana" });
});

test("senha aleatória tem o tamanho pedido e as classes exigidas", () => {
	const password = utils.randomPassword(20);
	assert.equal(password.length, 23);
	assert.match(password, /[A-Z]/);
	assert.match(password, /[a-z]/);
	assert.match(password, /[0-9]/);
	assert.notEqual(utils.randomPassword(20), password);
});

test("senha aleatória descarta bytes que enviesariam o alfabeto", () => {
	// Alfabeto de 57: 228 em diante cairia de novo no início; só 0 e 57 (→ "A") são aceitos.
	const fonte = (bytes) => bytes.map((_, index) => (index % 2 === 0 ? 255 : index % 4 === 1 ? 0 : 57));
	assert.equal(utils.randomPassword(4, fonte), "AAAAA7a");
});

test("ação do Google no desligamento tem padrão seguro", () => {
	assert.equal(utils.parseGoogleOffboardingAction("lock"), "lock");
	assert.equal(utils.parseGoogleOffboardingAction("suspend"), "suspend");
	assert.equal(utils.parseGoogleOffboardingAction("apagar"), "none");
	assert.equal(utils.parseGoogleOffboardingAction(undefined), "none");
});

test("as caixas da suspensão são lidas da auditoria, tolerando lixo", () => {
	assert.deepEqual(utils.mailboxIdsFromSuspensionMetadata(JSON.stringify({ mailboxIds: ["mbx_1", "", 3, "mbx_2"] })), ["mbx_1", "mbx_2"]);
	assert.deepEqual(utils.mailboxIdsFromSuspensionMetadata("{quebrado"), []);
	assert.deepEqual(utils.mailboxIdsFromSuspensionMetadata(null), []);
	assert.deepEqual(utils.mailboxIdsFromSuspensionMetadata(JSON.stringify({})), []);
});

test("a Directory API só é usada com admin do Workspace e conta de serviço", () => {
	assert.equal(directory.GoogleDirectoryClient.fromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: saJson }), null);
	assert.equal(directory.GoogleDirectoryClient.fromEnv({ GOOGLE_DIRECTORY_ADMIN_EMAIL: "admin@luwei.com.br" }), null);
	assert.equal(directory.getDirectoryAdminEmail({ GOOGLE_DIRECTORY_ADMIN_EMAIL: " Admin@Luwei.com.br " }), "admin@luwei.com.br");
	assert.ok(directory.GoogleDirectoryClient.fromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: saJson, GOOGLE_DIRECTORY_ADMIN_EMAIL: "admin@luwei.com.br" }));
});

function fakeGoogle(responses) {
	const calls = [];
	const fetch = async (url, init = {}) => {
		const target = String(url);
		if (target.startsWith("https://oauth2.googleapis.com/token")) {
			const body = new URLSearchParams(String(init.body));
			const claims = JSON.parse(Buffer.from(body.get("assertion").split(".")[1], "base64url").toString("utf8"));
			calls.push({ kind: "token", scope: claims.scope, sub: claims.sub });
			return Response.json({ access_token: `tok-${claims.scope.split("/").pop()}`, expires_in: 3600 });
		}
		calls.push({ kind: "api", method: init.method ?? "GET", url: target, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(init.body) : null });
		const next = responses.shift();
		return next ?? new Response(null, { status: 204 });
	};
	return { fetch, calls };
}

test("Directory: cria, consulta, trava e encerra sessões com os escopos certos", async () => {
	auth.clearGmailTokenCache();
	const google = fakeGoogle([
		new Response(JSON.stringify({ error: { message: "Resource Not Found: userKey" } }), { status: 404 }),
		Response.json({ primaryEmail: "Ana@luwei.com.br" }),
		Response.json({ primaryEmail: "ana@luwei.com.br", suspended: true }),
		Response.json({}),
		new Response(null, { status: 204 }),
	]);
	const client = new directory.GoogleDirectoryClient(auth.parseServiceAccount(saJson), "admin@luwei.com.br", { fetch: google.fetch });
	assert.equal(await client.getUser("ana@luwei.com.br"), null);
	const created = await client.createUser({ email: "ana@luwei.com.br", givenName: "Ana", familyName: "Silva", password: "Senha1234A7a", recoveryEmail: "ana@gmail.com" });
	assert.deepEqual(created, { primaryEmail: "ana@luwei.com.br", suspended: false });
	assert.deepEqual(await client.getUser("ana@luwei.com.br"), { primaryEmail: "ana@luwei.com.br", suspended: true, isAdmin: false });
	await client.resetPassword("ana@luwei.com.br", "Outra1234A7a");
	await client.signOut("ana@luwei.com.br");

	const api = google.calls.filter((call) => call.kind === "api");
	assert.equal(api[1].method, "POST");
	assert.equal(api[1].url, "https://admin.googleapis.com/admin/directory/v1/users");
	assert.deepEqual(api[1].body, { primaryEmail: "ana@luwei.com.br", name: { givenName: "Ana", familyName: "Silva" }, password: "Senha1234A7a", changePasswordAtNextLogin: true, recoveryEmail: "ana@gmail.com" });
	assert.equal(api[3].method, "PUT");
	assert.deepEqual(api[3].body, { password: "Outra1234A7a", changePasswordAtNextLogin: true });
	assert.equal(api[4].url, "https://admin.googleapis.com/admin/directory/v1/users/ana%40luwei.com.br/signOut");
	assert.equal(api[4].auth, "Bearer tok-admin.directory.user.security");
	assert.equal(api[0].auth, "Bearer tok-admin.directory.user");
	const tokens = google.calls.filter((call) => call.kind === "token");
	assert.ok(tokens.every((token) => token.sub === "admin@luwei.com.br"));
	assert.deepEqual([...new Set(tokens.map((token) => token.scope))].sort(), [directory.DIRECTORY_USER_SCOPE, directory.DIRECTORY_SECURITY_SCOPE].sort());
});

test("Directory: erro do Google vira DirectoryApiError com a mensagem dele", async () => {
	auth.clearGmailTokenCache();
	const google = fakeGoogle([new Response(JSON.stringify({ error: { message: "Not Authorized to access this resource/api" } }), { status: 403 })]);
	const client = new directory.GoogleDirectoryClient(auth.parseServiceAccount(saJson), "admin@luwei.com.br", { fetch: google.fetch });
	await assert.rejects(() => client.setSuspended("ana@luwei.com.br", true), (error) => error instanceof directory.DirectoryApiError && error.status === 403 && /Not Authorized/.test(error.message));
});
