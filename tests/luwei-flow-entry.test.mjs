import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, beforeEach } from "node:test";
import { installSqlite, loadFixture } from "./helpers/fixtures.mjs";

// Entrada pelo Luwei Flow: leitura das respostas, vínculo da conta e reverificação da sessão,
// sobre o SQLite real com todas as migrations. O Flow é um `fetch` de mentira.

const { migrations } = JSON.parse(readFileSync(new URL("../src/lib/migrations/bundle.json", import.meta.url), "utf8"));
const schema = migrations.flatMap((migration) => migration.statements).join("\n");
const mocks = {
	"@/db": "export function getDb(){return globalThis.luweiFlowEntry.db}",
	"@/lib/auth/device-keys": "export async function revokeAllDeviceKeys(){}",
};
const fixtures = await Promise.all([
	loadFixture({ name: "luwei-flow-utils", entryPoint: "src/lib/auth/luwei-flow-utils.ts", mocks: {} }),
	loadFixture({ name: "luwei-flow", entryPoint: "src/lib/auth/luwei-flow.ts", mocks }),
	loadFixture({ name: "luwei-flow-session", entryPoint: "src/lib/auth/session.ts", mocks }),
	loadFixture({
		name: "luwei-flow-client",
		entryPoint: "src/lib/auth/luwei-flow-client.ts",
		mocks: {
			"@/lib/auth/client": `export function setClientSessionToken(token){globalThis.luweiFlowClient.push(["set",token])}`,
		},
	}),
	loadFixture({ name: "luwei-flow-pending", entryPoint: "src/lib/auth/luwei-flow-pending.ts", mocks: {} }),
	loadFixture({ name: "luwei-flow-push", entryPoint: "src/lib/push/server.ts", mocks }),
	loadFixture({
		name: "luwei-flow-realtime",
		entryPoint: "server/runtime/realtime.ts",
		mocks: { "@/lib/realtime/revision": "export async function getUserMailRevision(){return 'r1'}" },
	}),
]);
const [utils, flow, session, client, pending, push, realtime] = await Promise.all(fixtures.map((fixture) => fixture.import()));

const FLOW_USER = "a1000000-0000-4000-8000-000000000001";
const OTHER_FLOW_USER = "a2000000-0000-4000-8000-000000000002";
const EMPRESA = "e1000000-0000-4000-8000-000000000001";
const FLOW_SESSION = "51000000-0000-4000-8000-000000000001";
const env = { LUWEI_FLOW_ACCESS_URL: "https://flow.exemplo.test/functions/v1/produto-acesso", LUWEI_FLOW_ACCESS_KEY: "k".repeat(40) };
const realFetch = globalThis.fetch;
let sqlite;
let calls;

function flowAnswers(answer) {
	globalThis.fetch = async (url, init) => {
		calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
		if (answer instanceof Error) throw answer;
		return new Response(JSON.stringify(answer.body), { status: answer.status });
	};
}

function addUser(id, email, { disabled = 0, deletedAt = null, flowUserId = null } = {}) {
	sqlite.prepare(
		`INSERT INTO users (id, email, password_hash, name, disabled, deleted_at, flow_user_id, created_at)
		 VALUES (?, ?, '$2b$12$hash', 'Pessoa', ?, ?, ?, 1)`,
	).run(id, email, disabled, deletedAt, flowUserId);
}
const linkOf = (id) => sqlite.prepare("SELECT flow_user_id FROM users WHERE id = ?").get(id).flow_user_id;
const sessionCount = () => sqlite.prepare("SELECT count(*) AS n FROM sessions").get().n;

beforeEach(() => {
	sqlite?.close();
	sqlite = installSqlite("luweiFlowEntry", { schema });
	calls = [];
});
after(() => {
	sqlite?.close();
	delete globalThis.luweiFlowEntry;
	delete globalThis.luweiFlowClient;
	globalThis.fetch = realFetch;
	for (const fixture of fixtures) fixture.dispose();
});

test("a identidade só é aceita completa e bem formada", () => {
	const body = { flow_user_id: FLOW_USER, email_verificado: "Pessoa@Exemplo.Test", empresa_id: EMPRESA, flow_session_id: FLOW_SESSION, reverificar_em_segundos: 900 };
	assert.deepEqual(utils.parseLuweiFlowIdentity({ status: 200, body }), {
		flowUserId: FLOW_USER, verifiedEmail: "pessoa@exemplo.test", empresaId: EMPRESA, flowSessionId: FLOW_SESSION,
	});
	assert.equal(utils.parseLuweiFlowIdentity({ status: 200, body: { ...body, email_verificado: null } }).verifiedEmail, null);
	assert.equal(utils.parseLuweiFlowIdentity({ status: 403, body }), null);
	assert.equal(utils.parseLuweiFlowIdentity({ status: 200, body: { ...body, flow_user_id: "x" } }), null);
	assert.equal(utils.parseLuweiFlowIdentity({ status: 200, body: { ...body, email_verificado: 7 } }), null);
	assert.equal(utils.parseLuweiFlowIdentity(null), null);
});

test("a verificação só libera com ativo verdadeiro", () => {
	assert.equal(utils.parseLuweiFlowVerification({ status: 200, body: { ativo: true } }), "active");
	assert.equal(utils.parseLuweiFlowVerification({ status: 200, body: { ativo: false } }), "inactive");
	assert.equal(utils.parseLuweiFlowVerification({ status: 401, body: null }), "inactive");
	assert.equal(utils.parseLuweiFlowVerification({ status: 403, body: null }), "inactive");
	assert.equal(utils.parseLuweiFlowVerification({ status: 503, body: null }), "unavailable");
	assert.equal(utils.parseLuweiFlowVerification({ status: 200, body: { ativo: "true" } }), "unavailable");
	assert.equal(utils.parseLuweiFlowVerification(null), "unavailable");
});

test("o código e o endereço da função têm formato fixo", () => {
	assert.ok(utils.LUWEI_FLOW_CODE_PATTERN.test("A".repeat(43)));
	assert.ok(!utils.LUWEI_FLOW_CODE_PATTERN.test("A".repeat(42)));
	assert.ok(!utils.LUWEI_FLOW_CODE_PATTERN.test(`${"A".repeat(42)}/`));
	assert.ok(utils.isLuweiFlowAccessUrlAllowed("https://flow.exemplo.test/x"));
	assert.ok(utils.isLuweiFlowAccessUrlAllowed("http://127.0.0.1:9999/x"));
	assert.ok(!utils.isLuweiFlowAccessUrlAllowed("http://flow.exemplo.test/x"));
	assert.ok(!utils.isLuweiFlowAccessUrlAllowed(undefined));
});

test("sem chave configurada a entrada fica desligada e o Flow não é chamado", async () => {
	flowAnswers({ status: 200, body: {} });
	assert.equal(flow.isLuweiFlowEntryConfigured({ LUWEI_FLOW_ACCESS_URL: env.LUWEI_FLOW_ACCESS_URL }), false);
	assert.equal(flow.isLuweiFlowEntryConfigured({ ...env, LUWEI_FLOW_ACCESS_KEY: "curta" }), false);
	assert.equal(await flow.redeemLuweiFlowCode({ LUWEI_FLOW_ACCESS_URL: env.LUWEI_FLOW_ACCESS_URL }, "A".repeat(43)), null);
	assert.equal(calls.length, 0);
});

test("a troca manda o produto e a chave e lê a identidade", async () => {
	flowAnswers({ status: 200, body: { flow_user_id: FLOW_USER, email_verificado: "p@exemplo.test", empresa_id: EMPRESA, flow_session_id: FLOW_SESSION, reverificar_em_segundos: 900 } });
	const identity = await flow.redeemLuweiFlowCode(env, "A".repeat(43));
	assert.equal(identity.flowUserId, FLOW_USER);
	assert.equal(calls[0].url, env.LUWEI_FLOW_ACCESS_URL);
	assert.equal(calls[0].headers["x-luwei-produto-chave"], env.LUWEI_FLOW_ACCESS_KEY);
	assert.deepEqual(calls[0].body, { acao: "trocar", codigo: "A".repeat(43), produto: "luwei-mail" });
	flowAnswers({ status: 403, body: { error: "negado" } });
	assert.equal(await flow.redeemLuweiFlowCode(env, "A".repeat(43)), null);
	flowAnswers(new Error("rede"));
	assert.equal(await flow.redeemLuweiFlowCode(env, "A".repeat(43)), null);
});

test("o primeiro vínculo é pelo e-mail confirmado e depois vale o identificador", async () => {
	addUser("u1", "pessoa@exemplo.test");
	const first = await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "pessoa@exemplo.test" });
	assert.equal(first.id, "u1");
	assert.equal(linkOf("u1"), FLOW_USER);
	// O endereço de login mudou e o Flow não manda e-mail: o vínculo continua valendo.
	sqlite.exec("UPDATE users SET email = 'novo@exemplo.test' WHERE id = 'u1'");
	const again = await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: null });
	assert.equal(again.id, "u1");
});

test("sem conta, sem e-mail confirmado ou com conta de outra pessoa não entra", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: OTHER_FLOW_USER });
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "pessoa@exemplo.test" }), null);
	assert.equal(linkOf("u1"), OTHER_FLOW_USER);
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "ninguem@exemplo.test" }), null);
	addUser("u2", "livre@exemplo.test");
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: null }), null);
	assert.equal(linkOf("u2"), null);
	assert.equal(sqlite.prepare("SELECT count(*) AS n FROM users").get().n, 2);
});

test("conta desativada ou excluída não entra nem é vinculada", async () => {
	addUser("u1", "desativada@exemplo.test", { disabled: 1 });
	addUser("u2", "excluida@exemplo.test", { deletedAt: 5 });
	addUser("u3", "vinculada@exemplo.test", { disabled: 1, flowUserId: OTHER_FLOW_USER });
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "desativada@exemplo.test" }), null);
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "excluida@exemplo.test" }), null);
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: OTHER_FLOW_USER, verifiedEmail: null }), null);
	assert.equal(linkOf("u1"), null);
	assert.equal(linkOf("u2"), null);
});

function addMailbox(id, userId, address, { type = "personal", disabled = 0 } = {}) {
	const [localPart, hostname] = address.split("@");
	sqlite.prepare("INSERT OR IGNORE INTO domains (id, user_id, hostname, zone_id, status, created_at) VALUES (?, ?, ?, 'manual', 'active', 1)").run(`d-${hostname}`, userId, hostname);
	sqlite.prepare("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1)").run(id, userId, `d-${hostname}`, localPart, type, disabled);
}

test("sem conta com esse login, o primeiro vínculo é pelo endereço de uma caixa pessoal", async () => {
	addUser("u1", "pessoa@exemplo.test");
	addMailbox("m1", "u1", "pessoa@outra.test");
	const first = await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "pessoa@outra.test" });
	assert.equal(first.id, "u1");
	assert.equal(linkOf("u1"), FLOW_USER);
	assert.equal(sqlite.prepare("SELECT count(*) AS n FROM users").get().n, 1);
});

test("a conta duplicada desativada com o mesmo login não impede o vínculo pela caixa", async () => {
	addUser("u1", "pessoa@exemplo.test");
	addUser("dup", "pessoa@outra.test", { disabled: 1 });
	addMailbox("m1", "u1", "pessoa@outra.test");
	assert.equal((await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "pessoa@outra.test" })).id, "u1");
	assert.equal(linkOf("dup"), null);
});

test("a caixa não vincula quando a conta com o login está ativa, nem caixa compartilhada, desativada ou de dono inapto", async () => {
	addUser("u1", "pessoa@exemplo.test");
	addUser("u2", "dona@outra.test", { flowUserId: OTHER_FLOW_USER });
	// O login é de uma conta ativa de outra pessoa do Flow: a caixa de u1 com o mesmo endereço não decide.
	addMailbox("m1", "u1", "dona@outra.test");
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "dona@outra.test" }), null);
	addMailbox("m2", "u1", "equipe@outra.test", { type: "shared" });
	addMailbox("m3", "u1", "parada@outra.test", { disabled: 1 });
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "equipe@outra.test" }), null);
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "parada@outra.test" }), null);
	addUser("u3", "fora@exemplo.test", { disabled: 1 });
	addMailbox("m4", "u3", "fora@outra.test");
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "fora@outra.test" }), null);
	// A dona da caixa já é de outra pessoa do Flow: o vínculo não troca.
	addMailbox("m5", "u2", "segunda@outra.test");
	assert.equal(await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "segunda@outra.test" }), null);
	assert.equal(linkOf("u1"), null);
	assert.equal(linkOf("u2"), OTHER_FLOW_USER);
});

test("duas pessoas do Flow não ficam com a mesma conta nem uma pessoa com duas contas", async () => {
	addUser("u1", "pessoa@exemplo.test");
	addUser("u2", "outra@exemplo.test");
	assert.equal((await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "pessoa@exemplo.test" })).id, "u1");
	// A mesma pessoa, agora com outro e-mail confirmado no Flow, continua na conta vinculada.
	assert.equal((await flow.resolveLuweiFlowUser({}, { flowUserId: FLOW_USER, verifiedEmail: "outra@exemplo.test" })).id, "u1");
	assert.equal(linkOf("u2"), null);
	assert.throws(() => sqlite.prepare("UPDATE users SET flow_user_id = ? WHERE id = 'u2'").run(FLOW_USER), /UNIQUE/);
});

test("sessão aberta pelo Flow é reconsultada depois do intervalo e a por senha nunca é", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	flowAnswers({ status: 200, body: { ativo: true } });
	const senha = await session.createSession(env, "u1");
	const flowToken = await session.createSession(env, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	assert.ok(await session.getSessionFromToken(env, senha));
	assert.ok(await session.getSessionFromToken(env, flowToken));
	assert.equal(calls.length, 0, "dentro do intervalo não consulta o Flow");

	sqlite.exec("UPDATE sessions SET flow_checked_at = 1, created_at = 1");
	assert.ok(await session.getSessionFromToken(env, senha));
	assert.equal(calls.length, 0, "sessão por senha não depende do Flow");
	assert.ok(await session.getSessionFromToken(env, flowToken));
	assert.deepEqual(calls[0].body, { acao: "verificar", flow_user_id: FLOW_USER, empresa_id: EMPRESA, flow_session_id: FLOW_SESSION, produto: "luwei-mail" });
	assert.ok(await session.getSessionFromToken(env, flowToken));
	assert.equal(calls.length, 1, "a confirmação renova o intervalo");
});

test("negada, a sessão do Flow é apagada; com o Flow fora do ar, é recusada e mantida", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	const senha = await session.createSession(env, "u1");
	const flowToken = await session.createSession(env, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");

	flowAnswers({ status: 503, body: null });
	assert.equal(await session.getSessionFromToken(env, flowToken), null);
	assert.equal(await session.getUserFromSession(env, flowToken), null);
	assert.equal(sessionCount(), 2);
	flowAnswers(new Error("rede"));
	assert.equal(await session.getSessionFromToken(env, flowToken), null);
	assert.equal(sessionCount(), 2);

	flowAnswers({ status: 200, body: { ativo: false } });
	assert.equal(await session.getSessionFromToken(env, flowToken), null);
	assert.equal(sessionCount(), 1);
	assert.ok(await session.getSessionFromToken(env, senha), "a sessão por senha continua");
});

test("sessão do Flow de conta que perdeu o vínculo ou a chave do produto não continua", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	flowAnswers({ status: 200, body: { ativo: true } });
	const semChave = await session.createSession(env, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");
	assert.equal(await session.getSessionFromToken({}, semChave), null);
	assert.equal(sessionCount(), 1, "sem configuração recusa sem apagar");
	sqlite.exec("UPDATE users SET flow_user_id = NULL");
	assert.equal(await session.getSessionFromToken(env, semChave), null);
	assert.equal(sessionCount(), 0);
	assert.equal(calls.length, 0);
});

test("a confirmação guarda no navegador o token da sessão aberta pelo Flow", async () => {
	globalThis.luweiFlowClient = [];
	const requests = [];
	globalThis.fetch = async (url, init) => {
		requests.push({ url, init });
		return new Response(JSON.stringify({ ok: true, token: "token-novo" }), { status: 200 });
	};
	assert.equal(await client.confirmLuweiFlowEntry("u1"), true);
	assert.deepEqual(globalThis.luweiFlowClient, [["set", "token-novo"]]);
	assert.equal(requests[0].url, "/api/auth/luwei-flow/confirmar");
	assert.equal(requests[0].init.method, "POST");
	// Sem Authorization: quem identifica a entrada é o cookie da entrada pendente, não o token antigo.
	assert.deepEqual(Object.keys(requests[0].init.headers), ["Content-Type"]);
	// A conta mostrada na tela vai junto, para o servidor recusar se a entrada pendente for de outra.
	assert.deepEqual(JSON.parse(requests[0].init.body), { userId: "u1" });
});

test("confirmação recusada não mexe no token que o navegador já tinha", async () => {
	for (const answer of [
		() => new Response(JSON.stringify({ error: "Denied" }), { status: 403 }),
		() => new Response(JSON.stringify({ ok: true }), { status: 200 }),
		() => new Response("<html>", { status: 200 }),
		() => { throw new Error("rede"); },
	]) {
		globalThis.luweiFlowClient = [];
		globalThis.fetch = async () => answer();
		assert.equal(await client.confirmLuweiFlowEntry("u1"), false);
		assert.deepEqual(globalThis.luweiFlowClient, []);
	}
});

test("a entrada pendente só abre inteira, com a mesma chave e dentro do prazo", async () => {
	const key = "k".repeat(40);
	const entry = { userId: "u1", flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA };
	const now = 1_800_000_000_000;
	const sealed = await pending.sealLuweiFlowPendingEntry(key, entry, now);
	assert.deepEqual(await pending.openLuweiFlowPendingEntry(key, sealed, now + 299_000), entry);
	assert.equal(await pending.openLuweiFlowPendingEntry(key, sealed, now + 300_000), null);
	assert.equal(await pending.openLuweiFlowPendingEntry("x".repeat(40), sealed, now), null);
	assert.equal(await pending.openLuweiFlowPendingEntry(undefined, sealed, now), null);
	assert.equal(await pending.openLuweiFlowPendingEntry(key, undefined, now), null);
	assert.equal(await pending.openLuweiFlowPendingEntry(key, "", now), null);
	assert.equal(await pending.openLuweiFlowPendingEntry(key, "abc", now), null);
	assert.equal(await pending.openLuweiFlowPendingEntry(key, `${sealed}.x`, now), null);

	// Carga trocada com a assinatura antiga: outra conta não entra.
	const [, signature] = sealed.split(".");
	const forged = Buffer.from(JSON.stringify({ u: "u2", s: FLOW_SESSION, e: EMPRESA, x: now + 300_000 })).toString("base64url");
	assert.equal(await pending.openLuweiFlowPendingEntry(key, `${forged}.${signature}`, now), null);
});

test("a conta à espera do aceite é relida: desativada, apagada ou sem vínculo não entra", async () => {
	addUser("u1", "a@exemplo.test", { flowUserId: FLOW_USER });
	addUser("u2", "b@exemplo.test", { flowUserId: OTHER_FLOW_USER, disabled: 1 });
	addUser("u3", "c@exemplo.test");
	const dbEnv = { ...env, DB: {} };
	assert.equal((await flow.getLuweiFlowPendingUser(dbEnv, "u1")).email, "a@exemplo.test");
	assert.equal(await flow.getLuweiFlowPendingUser(dbEnv, "u2"), null);
	assert.equal(await flow.getLuweiFlowPendingUser(dbEnv, "u3"), null);
	assert.equal(await flow.getLuweiFlowPendingUser(dbEnv, "nao-existe"), null);
});

test("notificação push de sessão aberta pelo Flow só sai com a reverificação em dia", async () => {
	const vapid = createECDH("prime256v1");
	vapid.generateKeys();
	const pushEnv = {
		...env,
		VAPID_PUBLIC_KEY: vapid.getPublicKey().toString("base64url"),
		VAPID_PRIVATE_KEY: Buffer.concat([Buffer.alloc(32), vapid.getPrivateKey()]).subarray(-32).toString("base64url"),
		VAPID_SUBJECT: "mailto:ti@exemplo.test",
	};
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	const senha = await session.createSession(pushEnv, "u1");
	await session.createSession(pushEnv, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	const rows = sqlite.prepare("SELECT id, flow_session_id FROM sessions").all();
	const subscribe = (id, sessionId, endpoint) => {
		const device = createECDH("prime256v1");
		device.generateKeys();
		sqlite.prepare("INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at) VALUES (?, 'u1', ?, ?, ?, ?, 1, 1)")
			.run(id, sessionId, endpoint, device.getPublicKey().toString("base64url"), randomBytes(16).toString("base64url"));
	};
	subscribe("p-senha", rows.find((row) => !row.flow_session_id).id, "https://fcm.googleapis.com/fcm/send/senha");
	subscribe("p-flow", rows.find((row) => row.flow_session_id).id, "https://fcm.googleapis.com/fcm/send/flow");

	let delivered;
	const flowSays = (answer) => {
		delivered = [];
		calls = [];
		globalThis.fetch = async (url, init) => {
			if (String(url).startsWith("https://fcm.googleapis.com/")) {
				delivered.push(String(url).split("/").pop());
				return new Response(null, { status: 201 });
			}
			calls.push(JSON.parse(init.body));
			return new Response(JSON.stringify(answer.body), { status: answer.status });
		};
	};
	const notify = () => push.sendPushContent(pushEnv, ["u1"], { title: "Assunto", body: "De alguém", tag: "m1", url: "/inbox/m1" });

	flowSays({ status: 200, body: { ativo: true } });
	await notify();
	assert.deepEqual(delivered.sort(), ["flow", "senha"]);
	assert.equal(calls.length, 0, "dentro do intervalo não consulta o Flow");

	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");
	flowSays({ status: 503, body: null });
	await notify();
	assert.deepEqual(delivered, ["senha"], "com o Flow fora do ar o aviso da sessão do Flow não sai");
	assert.equal(sessionCount(), 2);

	flowSays({ status: 200, body: { ativo: true } });
	await notify();
	assert.deepEqual(delivered.sort(), ["flow", "senha"]);
	assert.equal(calls.length, 1);

	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");
	flowSays({ status: 200, body: { ativo: false } });
	await notify();
	assert.deepEqual(delivered, ["senha"], "quem perdeu a concessão não recebe mais assunto e remetente");
	assert.equal(sessionCount(), 1);
	assert.ok(await session.getSessionFromToken(pushEnv, senha));
});

test("a conexão em tempo real de sessão do Flow recebe prazo; a por senha não", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	addUser("u2", "fora@exemplo.test", { disabled: 1 });
	flowAnswers({ status: 200, body: { ativo: true } });
	const senha = await session.createSession(env, "u1");
	const flowToken = await session.createSession(env, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	const desativada = await session.createSession(env, "u2");
	const now = Date.now();

	assert.deepEqual(await session.getRealtimeAccess(env, senha), { userId: "u1", until: null });
	assert.equal(await session.getRealtimeAccess(env, desativada), null);
	assert.equal(await session.getRealtimeAccess(env, "token-que-nao-existe"), null);
	const fresh = await session.getRealtimeAccess(env, flowToken, now);
	assert.ok(fresh.until > now && fresh.until <= now + utils.LUWEI_FLOW_REVERIFY_MS);

	// Vencida e confirmada na hora: o prazo conta de agora, não da consulta antiga.
	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");
	assert.deepEqual(await session.getRealtimeAccess(env, flowToken, now), { userId: "u1", until: now + utils.LUWEI_FLOW_REVERIFY_MS });
	assert.equal(calls.length, 1);

	sqlite.exec("UPDATE sessions SET flow_checked_at = 1");
	flowAnswers({ status: 200, body: { ativo: false } });
	assert.equal(await session.getRealtimeAccess(env, flowToken, now), null);
});

test("conexão em tempo real com prazo vencido é fechada em vez de receber o aviso", () => {
	const registry = new realtime.RealtimeHubRegistry();
	const socket = () => {
		const fake = { sent: [], closed: null, handlers: {}, on(event, handler) { fake.handlers[event] = handler; }, send(data) { fake.sent.push(data); }, close(code) { fake.closed = code; } };
		return fake;
	};
	const senha = socket();
	const emDia = socket();
	const vencida = socket();
	registry.attach("u1", senha);
	registry.attach("u1", emDia, Date.now() + 60_000);
	registry.attach("u1", vencida, Date.now() - 1);

	registry.notify("u1", { type: "new_message", subject: "Assunto" });
	assert.equal(senha.sent.length, 1);
	assert.equal(emDia.sent.length, 1);
	assert.deepEqual(vencida.sent, []);
	assert.equal(vencida.closed, 4401);
	assert.equal(senha.closed, null);

	// O batimento do cliente também fecha a conexão vencida, mesmo sem e-mail novo.
	const outra = socket();
	registry.attach("u1", outra, Date.now() - 1);
	outra.handlers.message("ping");
	assert.deepEqual(outra.sent, []);
	assert.equal(outra.closed, 4401);
	emDia.handlers.message("ping");
	assert.deepEqual(emDia.sent.slice(1), ["pong"]);
});

test("o WebSocket federado ocioso fecha sozinho ao vencer o prazo", { timeout: 2_000 }, async () => {
	const { WebSocket, WebSocketServer } = await import("ws");
	const { once } = await import("node:events");
	const registry = new realtime.RealtimeHubRegistry();
	const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
	try {
		await once(server, "listening");
		server.on("connection", (socket) => registry.attach("u1", socket, Date.now() + 75));
		const browser = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
		try {
			const closed = once(browser, "close");
			await once(browser, "open");
			const [code] = await closed;
			assert.equal(code, 4401);
		} finally {
			browser.terminate();
		}
	} finally {
		for (const socket of server.clients) socket.terminate();
		await new Promise((resolve) => server.close(resolve));
	}
});

test("somente a entrada pendente com autorização assinada pode concluir automaticamente", async () => {
	const entry = { userId: "u1", flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA };
	const key = "k".repeat(40);
	const normal = await pending.sealLuweiFlowPendingEntry(key, entry);
	const automatic = await pending.sealLuweiFlowPendingEntry(key, { ...entry, autoConfirm: true });
	assert.equal((await pending.openLuweiFlowPendingEntry(key, normal)).autoConfirm, undefined);
	assert.equal((await pending.openLuweiFlowPendingEntry(key, automatic)).autoConfirm, true);
	const [payload] = automatic.split(".");
	assert.equal(await pending.openLuweiFlowPendingEntry(key, payload + "." + normal.split(".")[1]), null);
});

test("ativar MFA local encerra a sessão federada mesmo dentro do intervalo de revalidação", async () => {
	addUser("u1", "pessoa@exemplo.test", { flowUserId: FLOW_USER });
	const token = await session.createSession(env, "u1", { flowSessionId: FLOW_SESSION, flowEmpresaId: EMPRESA });
	const local = await session.createSession(env, "u1");
	sqlite.exec("UPDATE users SET totp_enabled = 1");
	assert.equal(await session.getSessionFromToken(env, token), null);
	assert.ok(await session.getSessionFromToken(env, local));
	assert.equal(sessionCount(), 1);
});
