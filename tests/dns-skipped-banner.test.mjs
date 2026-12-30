import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Uma conta Google conectada cria um domínio externo (gmail.com) cujo DNS não é nosso: ele
// recebe pela API do Gmail e nunca deve aparecer no aviso de DNS por configurar.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-dns-skipped-banner-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/components/dns-skipped-utils.ts")],
	outfile: join(outDir, "utils.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	logLevel: "silent",
});
const { needsDnsSetup } = await import(pathToFileURL(join(outDir, "utils.mjs")).href);

test("a domain added with DNS setup skipped is announced", () => {
	assert.equal(needsDnsSetup({ dnsSkipped: true, routingStatus: null }), true);
	assert.equal(needsDnsSetup({ dnsSkipped: true }), true);
});

test("a configured domain is not announced", () => {
	assert.equal(needsDnsSetup({ dnsSkipped: false, routingStatus: "ready" }), false);
});

test("the domain of a connected Google account is never announced, even when stored as skipped", () => {
	assert.equal(needsDnsSetup({ dnsSkipped: true, routingStatus: "external" }), false);
});

test("the notice is translated to Portuguese", () => {
	const en = JSON.parse(readFileSync(join(root, "src/lib/i18n/en.json"), "utf8"));
	for (const locale of ["pt-BR", "pt-PT"]) {
		const messages = JSON.parse(readFileSync(join(root, `public/locales/${locale}.json`), "utf8"));
		for (const key of ["dnsSkipped.warning", "dnsSkipped.review", "dnsSkipped.markDone"]) assert.notEqual(messages[key], en[key], `${locale} ${key}`);
		assert.match(messages["dnsSkipped.warning"], /\{domains\}/);
	}
});
