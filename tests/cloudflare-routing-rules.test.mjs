import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-cf-rules-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: { api: join(root, "src/lib/cloudflare-api.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});
const { listEmailRoutingRules, ensureEmailRoutingRuleToWorker } = await import(pathToFileURL(join(outDir, "api.mjs")).href);

const env = { CF_TOKEN: "token" };
const rule = (n) => ({
	id: `r${n}`,
	enabled: true,
	matchers: [{ type: "literal", field: "to", value: `user${n}@luweidev.com.br` }],
	actions: [{ type: "worker", value: ["mailflare"] }],
});

/** A zone with `total` rules, served like the Cloudflare API: paged, 20 per page by default. */
function fakeZone(t, total) {
	const rules = Array.from({ length: total }, (_, index) => rule(index + 1));
	const calls = [];
	const original = globalThis.fetch;
	t.after(() => { globalThis.fetch = original; });
	globalThis.fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		calls.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
		if (init.method === "POST") {
			const body = JSON.parse(init.body);
			if (rules.some((item) => item.matchers[0].value === body.matchers[0].value)) {
				return Response.json({ success: false, errors: [{ code: 2014, message: "Duplicated Zone rule" }] }, { status: 409 });
			}
			return Response.json({ success: true, result: { id: "new", ...body } });
		}
		const page = Number(url.searchParams.get("page") ?? 1);
		const size = Number(url.searchParams.get("per_page") ?? 20);
		return Response.json({ success: true, result: rules.slice((page - 1) * size, page * size) });
	};
	return calls;
}

test("routing rules are read across every page of the zone", async (t) => {
	const calls = fakeZone(t, 120);
	const rules = await listEmailRoutingRules(env, "zone");
	assert.equal(rules.length, 120);
	assert.equal(calls.length, 3);
});

test("a rule past the first page is reused instead of created again", async (t) => {
	const calls = fakeZone(t, 75);
	const result = await ensureEmailRoutingRuleToWorker(env, "zone", "User70@luweidev.com.br");
	assert.equal(result.id, "r70");
	assert.ok(!calls.some((call) => call.startsWith("POST")), "no duplicate rule is posted");
});
