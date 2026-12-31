import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after, afterEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// GET /email/routing/dns devolve a lista dos registros NECESSÁRIOS, existam ou não; o que está
// errado na zona vem em `errors` de GET /email/routing. O painel lia a lista como se fosse um
// objeto e nunca mostrava o que a Cloudflare acusava.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-email-routing-dns-state-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

const mocks = {
	"drizzle-orm": "export const eq=()=>({});export const and=()=>({});export const ne=()=>({});export const inArray=()=>({});",
	"@/db": "export function getDb(){throw new Error('sem banco');}",
	"@/db/schema": "export const domains={};export const mailboxes={};",
	"@/lib/mailboxes/domain-addresses": "export async function ensureMailboxDomainRouting(){}",
	"@/lib/domains/cloudflare-cleanup": "export async function deleteEmailRoutingRulesForDomain(){}",
	"@/lib/domains/provision": "export const isManualZone=(z)=>z==='manual';export async function provisionDomainOnCloudflare(){}",
	"@/lib/domains/rollback": "export async function rollbackDomainProvisioning(){}",
	"@/lib/domains/preflight": "export async function preflightDomain(){}",
	"@/lib/runtime": "export const hasCloudflareCredentials=()=>true;",
};

await build({
	stdin: { contents: "export { summariseDomainDns, getDomainDnsView } from './src/lib/domains/dns-view';", resolveDir: root, loader: "ts" },
	outfile: join(outDir, "view.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	alias: { "@": join(root, "src") },
	plugins: [{
		name: "mock-domain-deps",
		setup(builder) {
			const names = Object.keys(mocks).map((name) => name.replace(/[/.-]/g, "\\$&")).join("|");
			builder.onResolve({ filter: new RegExp(`^(${names})$`) }, (args) => ({ path: args.path, namespace: "mock" }));
			builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({ contents: mocks[args.path], loader: "js" }));
		},
	}],
	logLevel: "silent",
});
const { summariseDomainDns, getDomainDnsView } = await import(pathToFileURL(join(outDir, "view.mjs")).href);

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const SPF = '"v=spf1 include:_spf.mx.cloudflare.net ~all"';
const needed = (zone) => [
	{ type: "MX", name: zone, content: "route1.mx.cloudflare.net.", priority: 69, ttl: 1 },
	{ type: "TXT", name: `cf2024-1._domainkey.${zone}`, content: '"v=DKIM1; p=x"', ttl: 1 },
	{ type: "TXT", name: zone, content: SPF, ttl: 1 },
];
const spfErrors = (zone) => [
	{ code: "spf.foreign", existing: { id: "r1", name: zone, content: '"v=spf1 -all"', type: "TXT", ttl: 1 } },
	{ code: "spf.missing", missing: { name: zone, content: SPF, type: "TXT", ttl: 1 } },
];

/** `publicDns`: nomes TXT que resolvem; os demais respondem vazio. */
function mockApis({ zone = "example.com", settings, publicDns = [] }) {
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		if (url.hostname === "cloudflare-dns.com") {
			const name = url.searchParams.get("name");
			return Response.json({ Status: 0, Answer: publicDns.includes(name) ? [{ name, type: 16, TTL: 1, data: '"v=DKIM1; p=x"' }] : [] });
		}
		const result = url.pathname.endsWith("/email/routing/dns") ? needed(zone)
			: url.pathname.endsWith("/email/routing") ? settings
			: [];
		return Response.json({ success: true, errors: [], messages: [], result });
	};
}

const env = { CF_TOKEN: "dummy" };
const domain = (overrides = {}) => ({ id: "d1", hostname: "example.com", zoneId: "z1", routingEnabled: true, sendingProvider: "resend", receivingProvider: "cloudflare", ...overrides });

test("mostra o registro que a Cloudflare acusa como ausente", async () => {
	mockApis({ settings: { enabled: true, status: "misconfigured/locked", errors: spfErrors("example.com") } });
	const view = await getDomainDnsView(env, domain());
	assert.deepEqual(view.routing.missing.map((r) => [r.type, r.content]), [["TXT", SPF]]);
	assert.deepEqual(view.routing.records.map((r) => r.name), ["example.com", "cf2024-1._domainkey.example.com"]);
	const { summary } = await summariseDomainDns(env, domain());
	assert.deepEqual(summary.routing, { configured: false, missing: ["TXT"] });
});

test("zona pronta continua configurada", async () => {
	mockApis({ settings: { enabled: true, status: "ready" } });
	const { summary } = await summariseDomainDns(env, domain());
	assert.deepEqual(summary.routing, { configured: true, missing: [] });
});

test("zona sem Email Routing (e-mail no Google) não vira configurada pela lista de necessários", async () => {
	mockApis({ settings: { enabled: false, status: "unconfigured" } });
	const { summary } = await summariseDomainDns(env, domain({ routingEnabled: false, receivingProvider: "none" }));
	assert.deepEqual(summary.routing, { configured: false, missing: [] });
});

test("erro do domínio raiz não é atribuído a um subdomínio da mesma zona, nem o contrário", async () => {
	mockApis({ settings: { enabled: true, status: "misconfigured", errors: spfErrors("example.com") } });
	assert.deepEqual((await getDomainDnsView(env, domain({ hostname: "equipe.example.com" }))).routing.missing, []);
	mockApis({ settings: { enabled: true, status: "misconfigured", errors: spfErrors("equipe.example.com") } });
	assert.deepEqual((await getDomainDnsView(env, domain())).routing.missing, []);
});

test("a chave DKIM do Email Routing não vale como DKIM de envio do Resend", async () => {
	mockApis({ settings: { enabled: true, status: "ready" }, publicDns: ["cf2024-1._domainkey.example.com"] });
	const { audit } = await getDomainDnsView(env, domain());
	assert.equal(audit.dkim.name, "resend._domainkey.example.com");
	assert.equal(audit.dkim.status, "missing");
});
