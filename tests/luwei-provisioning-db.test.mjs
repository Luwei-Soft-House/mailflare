import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-provisioning-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: {
		service: join(root, "src/lib/provisioning/service.ts"),
		database: join(root, "server/runtime/sqlite-database.ts"),
		migrate: join(root, "server/runtime/migrate.ts"),
		db: join(root, "src/db/index.ts"),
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
const service = await load("service");
const { SqliteDatabase } = await load("database");
const { applyMigrations } = await load("migrate");
const { getDb } = await load("db");

/**
 * Instalação com a conta de integração `adm` (dona dos domínios), Ana (ativa, criada pela
 * integração), o gestor Bruno e uma conta de fora (criada por outro admin).
 */
async function setup(t) {
	const database = new SqliteDatabase(join(outDir, `p-${Math.random().toString(36).slice(2)}.sqlite`));
	t.after(() => database.db.close());
	await applyMigrations(database, join(root, "drizzle/migrations"));
	const now = Math.floor(Date.now() / 1000);
	const run = (sql, ...args) => database.db.prepare(sql).run(...args);
	run("INSERT INTO users (id, email, name, password_hash, role, is_primary_admin, created_at) VALUES ('adm', 'integracao@luweidev.com.br', 'Integração', 'x', 'admin', 1, ?)", now);
	run("INSERT INTO users (id, email, name, password_hash, created_by_user_id, created_at) VALUES ('ana', 'ana@luweidev.com.br', 'Ana', 'x', 'adm', ?)", now);
	run("INSERT INTO users (id, email, name, password_hash, created_by_user_id, created_at) VALUES ('bruno', 'bruno@luweidev.com.br', 'Bruno', 'x', 'adm', ?)", now);
	run("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ('outro', 'chefe@luweidev.com.br', 'Outro', 'x', 'admin', ?)", now);
	run("INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('dn', 'adm', 'luweidev.com.br', 'z', 'active', 'cloudflare', ?)", now);
	run("INSERT INTO domains (id, user_id, hostname, zone_id, status, receiving_provider, created_at) VALUES ('dg', 'adm', 'luwei.com.br', 'z2', 'active', 'none', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mb-ana', 'ana', 'dn', 'ana', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mb-bruno', 'bruno', 'dn', 'bruno', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, created_at) VALUES ('mb-chefe', 'outro', 'dn', 'chefe', ?)", now);
	run("INSERT INTO mailboxes (id, user_id, domain_id, local_part, type, created_at) VALUES ('mb-fin', 'adm', 'dn', 'financeiro', 'shared', ?)", now);
	run("INSERT INTO mailbox_aliases (id, mailbox_id, domain_id, local_part, created_at) VALUES ('al1', 'mb-ana', 'dn', 'ana.silva', ?)", now);
	run("INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ('s1', 'ana', 'h', ?, ?)", now + 3600, now);
	const env = { DB: database, INTERNAL_TEAM_LICENSE: "true" };
	const get = (sql, ...args) => database.db.prepare(sql).get(...args);
	const all = (sql, ...args) => database.db.prepare(sql).all(...args);
	return { env, database, get, all, db: database };
}

test("lookup: caixa por endereço e por alias, domínio com o modo e conta titular", async (t) => {
	const { env } = await setup(t);
	const found = await service.lookupAddress(env, "adm", "ana@luweidev.com.br");
	assert.equal(found.domain.provisioningMode, "native");
	assert.equal(found.mailbox.id, "mb-ana");
	assert.equal(found.mailbox.matchedAlias, false);
	assert.equal(found.account.id, "ana");
	assert.equal(found.account.disabled, false);

	const alias = await service.lookupAddress(env, "adm", "ana.silva@luweidev.com.br");
	assert.equal(alias.mailbox.id, "mb-ana");
	assert.equal(alias.mailbox.matchedAlias, true);
	assert.equal(alias.account, null);

	const missing = await service.lookupAddress(env, "adm", "nova@luweidev.com.br");
	assert.equal(missing.mailbox, null);
	assert.equal(missing.domain.hostname, "luweidev.com.br");

	const unmanaged = await service.lookupAddress(env, "adm", "chefe@luweidev.com.br");
	assert.equal(unmanaged.mailbox, null);
	assert.equal(unmanaged.unmanaged, true);

	const google = await service.lookupAddress(env, "adm", "x@luwei.com.br");
	assert.equal(google.domain.provisioningMode, "unavailable");
	const googleConfigured = await service.lookupAddress({ ...env, GOOGLE_SERVICE_ACCOUNT_JSON: "{}" }, "adm", "x@luwei.com.br");
	assert.equal(googleConfigured.domain.provisioningMode, "google_workspace");

	assert.deepEqual(await service.lookupAddress(env, "adm", "a@desconhecido.com"), { domain: null, mailbox: null });
});

test("suspender: bloqueia, derruba sessões, compartilha a caixa com o gestor e reativar desfaz", async (t) => {
	const { env, get, all } = await setup(t);
	const suspended = await service.suspendAccount(env, "adm", "ana", { delegates: [{ email: "bruno@luweidev.com.br" }], permission: "full_access", google: "lock" });
	assert.equal(suspended.ok, true);
	assert.deepEqual(suspended.mailboxIds, ["mb-ana"]);
	assert.deepEqual(suspended.google, { action: "lock", status: "skipped" });
	assert.equal(get("SELECT disabled FROM users WHERE id = 'ana'").disabled, 1);
	assert.equal(get("SELECT count(*) AS n FROM sessions WHERE user_id = 'ana'").n, 0);
	assert.deepEqual({ ...get("SELECT type, user_id FROM mailboxes WHERE id = 'mb-ana'") }, { type: "shared", user_id: "adm" });
	assert.deepEqual(all("SELECT user_id, permission FROM mailbox_access WHERE mailbox_id = 'mb-ana'").map((row) => ({ ...row })), [{ user_id: "bruno", permission: "full_access" }]);
	assert.equal(get("SELECT count(*) AS n FROM mailboxes WHERE id = 'mb-ana'").n, 1, "nada é apagado");

	// O endereço continua apontando para a caixa, agora com a conta titular suspensa.
	const looked = await service.lookupAddress(env, "adm", "ana@luweidev.com.br");
	assert.equal(looked.mailbox.type, "shared");
	assert.equal(looked.account.disabled, true);

	const again = await service.suspendAccount(env, "adm", "ana", { delegates: [], permission: "full_access", google: "none" });
	assert.equal(again.ok, true, "suspender de novo é idempotente");
	assert.deepEqual(again.mailboxIds, [], "a caixa já é compartilhada");

	// A segunda suspensão não tinha caixa pessoal: a reativação ainda devolve a da primeira.
	const reactivated = await service.reactivateAccount(env, "adm", "ana", { google: false });
	assert.equal(reactivated.ok, true);
	assert.deepEqual(reactivated.mailboxIds, ["mb-ana"]);
	assert.deepEqual({ ...get("SELECT type, user_id FROM mailboxes WHERE id = 'mb-ana'") }, { type: "personal", user_id: "ana" });

	// Depois de reativar, uma nova suspensão e reativação não ressuscitam histórico antigo.
	await service.suspendAccount(env, "adm", "ana", { delegates: [], permission: "full_access", google: "none" });
	const second = await service.reactivateAccount(env, "adm", "ana", { google: false });
	assert.deepEqual(second.mailboxIds, ["mb-ana"]);
});

test("reativar devolve as caixas da suspensão e remove os acessos temporários", async (t) => {
	const { env, get } = await setup(t);
	await service.suspendAccount(env, "adm", "ana", { delegates: [{ userId: "bruno" }], permission: "read_only", google: "none" });
	const reactivated = await service.reactivateAccount(env, "adm", "ana", { google: true });
	assert.equal(reactivated.ok, true);
	assert.deepEqual(reactivated.mailboxIds, ["mb-ana"]);
	assert.deepEqual(reactivated.google, { status: "skipped" });
	assert.deepEqual({ ...get("SELECT type, user_id FROM mailboxes WHERE id = 'mb-ana'") }, { type: "personal", user_id: "ana" });
	assert.equal(get("SELECT count(*) AS n FROM mailbox_access WHERE mailbox_id = 'mb-ana'").n, 0);
	assert.deepEqual({ ...get("SELECT disabled, must_change_password FROM users WHERE id = 'ana'") }, { disabled: 0, must_change_password: 1 });
	assert.equal(get("SELECT count(*) AS n FROM audit_logs WHERE target_user_id = 'ana'").n, 2);
});

test("suspender recusa admin, conta de fora e delegado inexistente", async (t) => {
	const { env, get } = await setup(t);
	assert.equal((await service.suspendAccount(env, "adm", "outro", { delegates: [], permission: "full_access", google: "none" })).code, "not_found");
	assert.equal((await service.suspendAccount(env, "adm", "adm", { delegates: [], permission: "full_access", google: "none" })).code, "not_found");
	const missing = await service.suspendAccount(env, "adm", "ana", { delegates: [{ email: "ninguem@luweidev.com.br" }], permission: "full_access", google: "none" });
	assert.equal(missing.code, "delegate_not_found");
	assert.equal(get("SELECT disabled FROM users WHERE id = 'ana'").disabled, 0, "nada muda quando o pedido é recusado");
});

test("acesso a caixa compartilhada: concede por e-mail, atualiza, lista e recusa quem não pode", async (t) => {
	const { env } = await setup(t);
	const db = getDb(env);
	assert.equal((await service.managedSharedMailbox(db, "adm", "mb-fin")).type, "shared");
	assert.equal(await service.managedSharedMailbox(db, "adm", "mb-chefe"), null);

	const granted = await service.grantMailboxAccess(db, "adm", "mb-fin", { email: "ana@luweidev.com.br", permission: "read_only" });
	assert.deepEqual(granted, { ok: true, userId: "ana", email: "ana@luweidev.com.br" });
	await service.grantMailboxAccess(db, "adm", "mb-fin", { userId: "ana", permission: "send_as" });
	const members = await service.listMailboxAccess(db, "mb-fin");
	assert.deepEqual(members.map((member) => [member.userId, member.permission]), [["ana", "send_as"]]);

	assert.equal((await service.grantMailboxAccess(db, "adm", "mb-fin", { userId: "outro", permission: "read_only" })).code, "account_not_found");
	assert.equal((await service.grantMailboxAccess(db, "adm", "mb-fin", { userId: "adm", permission: "read_only" })).code, "owner");
	await service.suspendAccount(env, "adm", "bruno", { delegates: [], permission: "full_access", google: "none" });
	assert.equal((await service.grantMailboxAccess(db, "adm", "mb-fin", { userId: "bruno", permission: "read_only" })).code, "account_not_found", "conta suspensa não recebe acesso");
});
