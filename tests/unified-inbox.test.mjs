import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-unified-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
await build({
	entryPoints: { labels: join(root, "src/components/messages/mailbox-label-utils.ts"), provider: join(root, "src/components/mailbox-provider-utils.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
	external: ["drizzle-orm"],
});
const { getMailboxLabels } = await import(pathToFileURL(join(outDir, "labels.mjs")).href);
const { resolveViewAllMailboxes } = await import(pathToFileURL(join(outDir, "provider.mjs")).href);

test("each mailbox gets a short label that never collides", () => {
	const labels = getMailboxLabels([
		{ id: "a", localPart: "lucas", hostname: "luweidev.com.br" },
		{ id: "b", localPart: "lucas", hostname: "luwei.com.br" },
		{ id: "c", localPart: "contato", hostname: "pefpb.com.br" },
		{ id: "d", localPart: "suporte", hostname: "pefpb.com.br" },
		{ id: "e", localPart: "ana", hostname: "luwei.com" },
	]);
	assert.equal(labels.get("a"), "luweidev");
	assert.equal(labels.get("b"), "luwei.com.br", "two domains start with luwei: the whole domain");
	assert.equal(labels.get("e"), "luwei.com");
	assert.equal(labels.get("c"), "contato@pefpb", "two mailboxes on one domain: the address part too");
	assert.equal(labels.get("d"), "suporte@pefpb");
});

test("the unified view is the default with several mailboxes and remembers the person's choice", () => {
	assert.equal(resolveViewAllMailboxes(null, 1), false, "one mailbox has nothing to unify");
	assert.equal(resolveViewAllMailboxes("1", 1), false);
	assert.equal(resolveViewAllMailboxes(null, 21), true);
	assert.equal(resolveViewAllMailboxes("0", 21), false);
	assert.equal(resolveViewAllMailboxes("1", 2), true);
});
