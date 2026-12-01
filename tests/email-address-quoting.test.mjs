import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "mailflare-address-quoting-"));
after(() => rmSync(outDir, { recursive: true, force: true }));

await build({
	entryPoints: [join(root, "src/lib/email/address.ts")],
	outfile: join(outDir, "address.mjs"),
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	logLevel: "silent",
	alias: { "@": join(root, "src") },
});
const address = await import(pathToFileURL(join(outDir, "address.mjs")).href);

test("a display name with quotes survives formatEmailAddress and parseEmailAddressParts", () => {
	const formatted = address.formatEmailAddress("maya@example.com", 'Maya "MJ" Chen');
	assert.equal(formatted, '"Maya \\"MJ\\" Chen" <maya@example.com>');
	assert.deepEqual(address.parseEmailAddressParts(formatted), { name: 'Maya "MJ" Chen', address: "maya@example.com" });
	assert.equal(address.getEmailAddress(formatted), "maya@example.com");
	assert.equal(address.normalizeEmailAddress(formatted), "maya@example.com");
	assert.equal(address.getEmailDisplayName(formatted), 'Maya "MJ" Chen');
});

test("a backslash in a display name is unescaped once", () => {
	const formatted = address.formatEmailAddress("ops@example.com", "Ops\\EU");
	assert.equal(formatted, '"Ops\\\\EU" <ops@example.com>');
	assert.deepEqual(address.parseEmailAddressParts(formatted), { name: "Ops\\EU", address: "ops@example.com" });
});

test("an escaped quote does not end the quoted name when splitting a list", () => {
	assert.deepEqual(address.splitEmailAddressList('"5\\" Screens, Inc" <sales@example.com>, bob@example.com'), [
		'"5\\" Screens, Inc" <sales@example.com>',
		"bob@example.com",
	]);
	assert.deepEqual(
		address.getEmailAddressList('"Maya \\"MJ\\" Chen" <Maya@Example.com>, "5\\" Screens, Inc" <sales@example.com>'),
		["maya@example.com", "sales@example.com"],
	);
});

test("plain and unquoted names still parse as before", () => {
	assert.deepEqual(address.parseEmailAddressParts('"Chen, Maya" <maya@example.com>'), { name: "Chen, Maya", address: "maya@example.com" });
	assert.deepEqual(address.parseEmailAddressParts("Ada <ada@example.com>"), { name: "Ada", address: "ada@example.com" });
	assert.deepEqual(address.parseEmailAddressParts("ada@example.com"), { name: null, address: "ada@example.com" });
	assert.deepEqual(address.splitEmailAddressList('"Chen, Maya" <maya@example.com>; bob@example.com'), [
		'"Chen, Maya" <maya@example.com>',
		"bob@example.com",
	]);
});

test("an empty quoted display name leaves just the address", () => {
	assert.deepEqual(address.parseEmailAddressParts('"" <ada@example.com>'), { name: null, address: "ada@example.com" });
});

test("address parsing matches the former header pattern and stays linear on hostile input", async () => {
	const { parseEmailAddressParts } = address;
	const legacy = (value) => {
		const trimmed = value.trim();
		const match = trimmed.match(/^(?:"((?:[^"\\]|\\.)*)"|([^<"]+))\s*<([^>]+)>$/);
		if (!match) return { name: null, address: trimmed };
		const quoted = match[1]?.replace(/\\(.)/g, "$1");
		return { name: (quoted ?? match[2] ?? "").trim() || null, address: match[3].trim() };
	};
	const alphabet = ['"', "\\", "<", ">", " ", "a", "@", "\n", "M"];
	let seed = 7;
	const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
	const samples = ['Maya <m@x.io>', '"Maya \\"MJ\\" Chen" <m@x.io>', "m@x.io", '"A <b>" <c@d>', "<a@b>", 'A "B" <c@d>', '"x\\', "Ana  <a@b> ", '"Ana"<a@b>', "A <<a@b>", "A <a@b>>"];
	for (let n = 0; n < 4000; n++) {
		let value = "";
		const length = next() % 14;
		for (let i = 0; i < length; i++) value += alphabet[next() % alphabet.length];
		samples.push(value);
	}
	for (const value of samples) assert.deepEqual(parseEmailAddressParts(value), legacy(value), JSON.stringify(value));

	const hostile = "!" + " ".repeat(200_000);
	const started = Date.now();
	parseEmailAddressParts(hostile);
	parseEmailAddressParts(`"${" ".repeat(200_000)}`);
	assert.ok(Date.now() - started < 500, "linear time");
});
