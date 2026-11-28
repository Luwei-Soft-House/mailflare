import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The admin API twins of the dashboard provider routes must stay behind an admin key with the
// `domains` scope and answer 401 before touching the domain.
const routes = [
	"src/app/api/v1/domains/[id]/sending/route.ts",
	"src/app/api/v1/domains/[id]/receiving/route.ts",
	"src/app/api/v1/domains/[id]/receiving/[provider]/route.ts",
	"src/app/api/v1/domains/[id]/resend/route.ts",
];

for (const path of routes) {
	test(`${path} requires an admin API key with the domains scope`, () => {
		const source = readFileSync(path, "utf8");
		assert.match(source, /authenticateAdminApiKey\(env, request, "domains"\)/);
		const authAt = source.indexOf("authenticateAdminApiKey(");
		const unauthorizedAt = source.indexOf("status: 401");
		const domainAt = source.indexOf("getDomainForUser(env, auth.userId");
		assert.ok(authAt > 0 && unauthorizedAt > authAt && domainAt > unauthorizedAt, "401 must come before reading the domain");
		assert.doesNotMatch(source, /requireUser\(/, "must not fall back to the session cookie");
	});
}

test("sending over the admin API cannot pick Cloudflare, whose DNS flow stays in the dashboard", () => {
	const source = readFileSync("src/app/api/v1/domains/[id]/sending/route.ts", "utf8");
	assert.match(source, /z\.enum\(\["none", "resend", "ses"\]\)/);
});

test("mailbox creation over the admin API honours useAllDomains and keeps true as the default", () => {
	const source = readFileSync("src/app/api/v1/mailboxes/utils.ts", "utf8");
	assert.match(source, /const useAllDomains = parsed\.data\.useAllDomains \?\? true;/);
	assert.match(source, /type: mailboxType, useAllDomains \}\);/);
	assert.match(source, /ensureMailboxDomainRouting\(env, db, \{ id, domainId: domain\.id, localPart, useAllDomains \}\)/);
	assert.match(readFileSync("src/lib/validators.ts", "utf8"), /useAllDomains: z\.boolean\(\)\.optional\(\),\n\}\);\n\nexport const updateManagedAccountSchema/);
});
