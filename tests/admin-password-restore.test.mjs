import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("an administrator reset or restore revokes unused recovery and enrolment links", () => {
	const source = read("src/app/api/accounts/[id]/route.ts");
	const reset = source.slice(source.indexOf("if (parsed.data.password) {\n\t\tawait deleteUserSessions"));
	assert.match(reset, /db\.delete\(passkeyEnrollmentGrants\)\.where\(and\(eq\(passkeyEnrollmentGrants\.userId, id\), isNull\(passkeyEnrollmentGrants\.usedAt\)\)\)/);
	assert.match(source, /restorePassword && !actorIsPrimary/, "only the primary admin restores a passkey-only account");
});

test("device sign-in refuses a temporary password that still has to be changed", () => {
	const source = read("src/app/api/auth/device/route.ts");
	const check = source.indexOf("if (user.mustChangePassword)");
	assert.ok(check > 0);
	assert.ok(check < source.indexOf("createDeviceKey("), "checked before any key is issued");
});
