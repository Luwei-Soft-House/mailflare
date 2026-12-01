import test from "node:test";
import assert from "node:assert/strict";
import { detectDesktopPlatform, installerContentType, matchesIfRange, isArmLinux, formatInstallerSize, formatReleaseDate, installerUrl, isDesktopPlatform, parseUpdateFeed, pickInstaller } from "../src/lib/desktop/download-utils.ts";

const WINDOWS_FEED = `version: 1.0.1
files:
  - url: Luwei-Mail-1.0.1-win.exe
    sha512: abc
    size: 237164648
  - url: Luwei-Mail-1.0.1-win-x64.exe
    size: 121882198
  - url: Luwei-Mail-1.0.1-win-arm64.exe
    size: 115874644
path: Luwei-Mail-1.0.1-win.exe
releaseDate: '2026-11-30T23:10:00.000Z'
`;
const urls = (files) => files.map((file) => file.url);

test("parseUpdateFeed lê versão e arquivos do latest.yml", () => {
	const feed = parseUpdateFeed(WINDOWS_FEED);
	assert.equal(feed.version, "1.0.1");
	assert.equal(feed.releaseDate, "2026-11-30T23:10:00.000Z");
	assert.deepEqual(urls(feed.files), ["Luwei-Mail-1.0.1-win.exe", "Luwei-Mail-1.0.1-win-x64.exe", "Luwei-Mail-1.0.1-win-arm64.exe"]);
	assert.equal(feed.files[0].size, 237164648);
	assert.equal(parseUpdateFeed("lixo"), null);
});

test("pickInstaller escolhe o instalador certo por plataforma", () => {
	const f = (...names) => names.map((url) => ({ url, size: null }));
	assert.equal(pickInstaller(parseUpdateFeed(WINDOWS_FEED).files, ".exe").url, "Luwei-Mail-1.0.1-win.exe");
	assert.equal(pickInstaller(f("Luwei-Mail-1.0.1-mac-universal.zip", "Luwei-Mail-1.0.1-mac-universal.dmg"), ".dmg").url, "Luwei-Mail-1.0.1-mac-universal.dmg");
	assert.equal(pickInstaller(f("Luwei-Mail-1.0.1-linux-x86_64.AppImage", "Luwei-Mail-1.0.1-linux-amd64.deb"), ".deb").url, "Luwei-Mail-1.0.1-linux-amd64.deb");
	assert.equal(pickInstaller(f("../../evil.exe"), ".exe"), null);
	assert.equal(pickInstaller([], ".dmg"), null);
});

test("installerUrl monta o link da Release da versão", () => {
	assert.equal(
		installerUrl("1.0.1", "Luwei-Mail-1.0.1-mac-universal.dmg"),
		"https://github.com/Luwei-Soft-House/mailflare/releases/download/desktop-v1.0.1/Luwei-Mail-1.0.1-mac-universal.dmg",
	);
});

test("detectDesktopPlatform e isDesktopPlatform", () => {
	assert.equal(detectDesktopPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
	assert.equal(detectDesktopPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)"), "mac");
	assert.equal(detectDesktopPlatform("Mozilla/5.0 (X11; Linux x86_64)"), "linux");
	assert.equal(detectDesktopPlatform("Mozilla/5.0 (Linux; Android 14)"), null);
	assert.equal(detectDesktopPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), null);
	assert.equal(isDesktopPlatform("mac"), true);
	assert.equal(isDesktopPlatform("constructor"), false);
});

test("formatInstallerSize e formatReleaseDate", () => {
	assert.equal(formatInstallerSize(237164648), "237 MB");
	assert.equal(formatInstallerSize(null), null);
	assert.match(formatReleaseDate("2026-11-30T23:10:00.000Z"), /30.*nov.*2026/);
	assert.equal(formatReleaseDate("x"), null);
});

test("Linux respeita a arquitetura; iPad em modo desktop não vira Mac", () => {
	const f = (...names) => names.map((url) => ({ url, size: null }));
	const arm = f("Luwei-Mail-1.0.1-linux-arm64.AppImage", "Luwei-Mail-1.0.1-linux-arm64.deb");
	const x64 = f("Luwei-Mail-1.0.1-linux-x86_64.AppImage", "Luwei-Mail-1.0.1-linux-amd64.deb", "Luwei-Mail-1.0.1-linux-arm64.AppImage");
	assert.equal(pickInstaller(arm, ".AppImage", "arm64").url, "Luwei-Mail-1.0.1-linux-arm64.AppImage");
	assert.equal(pickInstaller(arm, ".deb", "arm64").url, "Luwei-Mail-1.0.1-linux-arm64.deb");
	assert.equal(pickInstaller(x64, ".AppImage", "x64").url, "Luwei-Mail-1.0.1-linux-x86_64.AppImage");
	assert.equal(pickInstaller(f("Luwei-Mail-1.0.1-linux-arm64.AppImage"), ".AppImage", "x64"), null);
	assert.equal(isArmLinux("Mozilla/5.0 (X11; Linux aarch64)"), true);
	assert.equal(isArmLinux("Mozilla/5.0 (X11; Linux x86_64)"), false);
	assert.equal(isArmLinux("Mozilla/5.0 (Linux; Android 14; arm64)"), false);
	assert.equal(
		detectDesktopPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"),
		null,
	);
});

test("installerContentType por extensão", () => {
	assert.equal(installerContentType("Luwei-Mail-1.0.1-mac-universal.dmg"), "application/x-apple-diskimage");
	assert.equal(installerContentType("Luwei-Mail-1.0.1-win.exe"), "application/vnd.microsoft.portable-executable");
	assert.equal(installerContentType("Luwei-Mail-1.0.1-linux-amd64.deb"), "application/vnd.debian.binary-package");
	assert.equal(installerContentType("Luwei-Mail-1.0.1-linux-x86_64.AppImage"), "application/octet-stream");
});

test("matchesIfRange compara ETag forte ou data", () => {
	const h = new Headers({ etag: '"0x8DF"', "last-modified": "Mon, 30 Nov 2026 23:10:00 GMT" });
	assert.equal(matchesIfRange('"0x8DF"', h), true);
	assert.equal(matchesIfRange('"versao-antiga"', h), false);
	assert.equal(matchesIfRange('W/"0x8DF"', h), false);
	assert.equal(matchesIfRange("Mon, 30 Nov 2026 23:10:00 GMT", h), true);
	assert.equal(matchesIfRange("Sun, 29 Nov 2026 10:00:00 GMT", h), false);
});
