import assert from "node:assert/strict";
import test, { after } from "node:test";
import { concurrentPasswordWrite, installSqlite, loadFixture } from "./helpers/fixtures.mjs";

const fixture = await loadFixture({
	name: "account-password-race",
	entryPoint: "src/app/api/accounts/[id]/utils.ts",
	mocks: {
		"@/lib/auth/password": "export function hasPasswordHash(value){return !!value && value!=='!passkey-only'} export function hashPassword(value){return 'hashed-'+value}",
		"@/lib/auth/webauthn/grants": "export async function bumpSecurityVersion(){globalThis.accountPasswordRace.sqlite.exec('UPDATE users SET security_version=security_version+1')}",
	},
});
const { AccountSecurityChangedError, PasskeyOnlyPasswordError, updateAccountCredentials } = await fixture.import();
let sqlite;
after(() => { sqlite?.close(); delete globalThis.accountPasswordRace; fixture.dispose(); });

function setup({ concurrent = "", passwordHash = "$2b$12$old" } = {}) {
	sqlite?.close();
	sqlite = installSqlite("accountPasswordRace", {
		schema: `CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT NOT NULL, password_hash TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, security_version INTEGER NOT NULL DEFAULT 0, totp_enabled INTEGER NOT NULL DEFAULT 0, require_second_factor INTEGER NOT NULL DEFAULT 0);
			CREATE TABLE domains (id TEXT PRIMARY KEY, hostname TEXT NOT NULL);
			CREATE TABLE mailboxes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, domain_id TEXT NOT NULL, local_part TEXT NOT NULL, type TEXT NOT NULL, display_name TEXT, signature TEXT);
			INSERT INTO users VALUES ('target','old@example.test','Old Name','${passwordHash}',0,4,0,1);
			INSERT INTO domains VALUES ('dom','example.test');
			INSERT INTO mailboxes VALUES ('mbx','target','dom','old','personal','Old Name',NULL);`,
		beforeQuery: concurrentPasswordWrite(concurrent),
	});
}

const update = (db) => updateAccountCredentials(db, "target", {
	name: "New Name",
	email: "new@example.test",
	password: "new-password",
	disabled: true,
});
const row = () => sqlite.prepare("SELECT * FROM users WHERE id='target'").get();

test("an administrator password reset writes the account fields together", async () => {
	setup();
	await update(globalThis.accountPasswordRace.db);
	assert.equal(row().password_hash, "hashed-new-password");
	assert.equal(row().email, "new@example.test");
	assert.equal(row().name, "New Name");
	assert.equal(row().disabled, 1);
	assert.equal(row().security_version, 5);
	assert.equal(sqlite.prepare("SELECT display_name FROM mailboxes WHERE user_id='target'").get().display_name, "New Name");
});

test("an administrator password reset requires a change on the next sign-in", async () => {
	setup();
	await update(globalThis.accountPasswordRace.db);
	assert.equal(row().must_change_password, 1);
});

test("a concurrent passkey-only conversion keeps its existing error and password", async () => {
	setup({ concurrent: "UPDATE users SET password_hash='!passkey-only' WHERE id='target'" });
	await assert.rejects(update(globalThis.accountPasswordRace.db), (error) => error instanceof PasskeyOnlyPasswordError);
	assert.equal(row().password_hash, "!passkey-only");
	assert.equal(row().name, "Old Name");
	assert.equal(row().security_version, 4);
});

test("a concurrent security-version bump rejects the stale administrator snapshot", async () => {
	setup({ concurrent: "UPDATE users SET security_version=security_version+1 WHERE id='target'" });
	await assert.rejects(update(globalThis.accountPasswordRace.db), (error) => error instanceof AccountSecurityChangedError);
	assert.equal(row().password_hash, "$2b$12$old");
	assert.equal(row().name, "Old Name");
});

test("a concurrent password change is not overwritten by an administrator reset", async () => {
	setup({ concurrent: "UPDATE users SET password_hash='$2b$12$other', security_version=security_version+1 WHERE id='target'" });
	await assert.rejects(update(globalThis.accountPasswordRace.db), (error) => error instanceof AccountSecurityChangedError);
	assert.equal(row().password_hash, "$2b$12$other");
	assert.equal(row().name, "Old Name");
});

test("a passkey-only account is rejected before the write", async () => {
	setup({ passwordHash: "!passkey-only" });
	await assert.rejects(update(globalThis.accountPasswordRace.db), (error) => error instanceof PasskeyOnlyPasswordError);
	assert.equal(row().password_hash, "!passkey-only");
});

test("an administrator rename refreshes an untouched automatic signature and keeps an edited one", async () => {
	const { automaticMailboxSignature } = await import("../src/lib/branding/signature-templates.ts");
	setup();
	const generated = automaticMailboxSignature("luweidev.com.br", { localPart: "old", displayName: "Old Name" });
	sqlite.exec("UPDATE domains SET hostname='luweidev.com.br'");
	sqlite.prepare("UPDATE mailboxes SET signature=?").run(generated);
	await update(globalThis.accountPasswordRace.db);
	const signature = () => sqlite.prepare("SELECT signature FROM mailboxes WHERE id='mbx'").get().signature;
	assert.equal(signature(), automaticMailboxSignature("luweidev.com.br", { localPart: "old", displayName: "New Name" }));

	setup();
	sqlite.exec("UPDATE domains SET hostname='luweidev.com.br'");
	sqlite.prepare("UPDATE mailboxes SET signature=?").run("Minha assinatura");
	await update(globalThis.accountPasswordRace.db);
	assert.equal(signature(), "Minha assinatura");
});

test("the primary admin can turn a passkey-only account back into a password account", async () => {
	setup({ passwordHash: "!passkey-only" });
	await updateAccountCredentials(globalThis.accountPasswordRace.db, "target", { name: "Old Name", password: "temporaria-123", restorePassword: true });
	assert.equal(row().password_hash, "hashed-temporaria-123");
	assert.equal(row().require_second_factor, 0, "the temporary password alone signs in");
	assert.equal(row().security_version, 5, "older sessions and grants stop working");
});

test("restoring never lifts the second factor of an account that already had a password", async () => {
	setup();
	await updateAccountCredentials(globalThis.accountPasswordRace.db, "target", { name: "Old Name", password: "nova-senha-123", restorePassword: true });
	assert.equal(row().password_hash, "hashed-nova-senha-123");
	assert.equal(row().require_second_factor, 1);
});
