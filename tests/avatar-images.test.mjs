import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(root, "tests", ".tmp-avatar-"));
after(() => rmSync(outDir, { recursive: true, force: true }));
await build({
	entryPoints: { images: join(root, "src/lib/avatar-images.ts") },
	outdir: outDir,
	outExtension: { ".js": ".mjs" },
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node22",
	tsconfig: join(root, "tsconfig.json"),
	logLevel: "silent",
});
const { getOptimizedAvatarFiles, storeAvatarImages } = await import(pathToFileURL(join(outDir, "images.mjs")).href);

const form = (type, previewType = type) => {
	const data = new FormData();
	data.set("file", new File([new Uint8Array(2048)], "avatar", { type }));
	data.set("preview", new File([new Uint8Array(128)], "avatar-preview", { type: previewType }));
	return data;
};

test("avatars re-encoded as JPEG (Safari has no WebP encoder) are accepted and stored as JPEG", async () => {
	const images = getOptimizedAvatarFiles(form("image/jpeg"));
	assert.ok(images);
	const stored = new Map();
	await storeAvatarImages({ put: async (key, _body, options) => stored.set(key, options.httpMetadata.contentType) }, "avatars/u1", images.full, images.preview);
	assert.deepEqual(Object.fromEntries(stored), { "avatars/u1": "image/jpeg", "avatars/u1:preview": "image/jpeg" });
});

test("WebP avatars are still accepted; anything else the browser did not re-encode is refused", () => {
	assert.ok(getOptimizedAvatarFiles(form("image/webp")));
	assert.equal(getOptimizedAvatarFiles(form("image/png")), null);
	assert.equal(getOptimizedAvatarFiles(form("image/svg+xml")), null);
	assert.equal(getOptimizedAvatarFiles(form("image/webp", "text/html")), null);
});
