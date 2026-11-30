"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
	DEFAULT_APP_URL,
	resolveAppUrl,
	isAppUrl,
	isExternalOpenable,
	readInboxUnread,
	isAllowedPermission,
	sanitizeBounds,
} = require("../src/utils");

test("resolveAppUrl usa produção por padrão e exige https", () => {
	assert.equal(resolveAppUrl(undefined), DEFAULT_APP_URL);
	assert.equal(resolveAppUrl("https://mail.luwei.com.br/inbox"), "https://mail.luwei.com.br");
	assert.equal(resolveAppUrl("http://localhost:3000"), "http://localhost:3000");
	assert.throws(() => resolveAppUrl("http://mail.luwei.com.br"));
});

test("isAppUrl só aceita a mesma origem", () => {
	const origin = "https://mail.luwei.com.br";
	assert.equal(isAppUrl("https://mail.luwei.com.br/inbox/1", origin), true);
	assert.equal(isAppUrl("https://mail.luwei.com.br.evil.com/", origin), false);
	assert.equal(isAppUrl("http://mail.luwei.com.br/", origin), false);
	assert.equal(isAppUrl("file:///etc/passwd", origin), false);
	assert.equal(isAppUrl("lixo", origin), false);
});

test("isExternalOpenable bloqueia esquemas perigosos", () => {
	assert.equal(isExternalOpenable("https://luwei.com.br"), true);
	assert.equal(isExternalOpenable("mailto:a@b.com"), true);
	assert.equal(isExternalOpenable("file:///C:/Windows/system32/calc.exe"), false);
	assert.equal(isExternalOpenable("javascript:alert(1)"), false);
	assert.equal(isExternalOpenable("smb://host/share"), false);
});

test("readInboxUnread lê o contador da API", () => {
	assert.equal(readInboxUnread({ counts: { folders: { inbox: { unread: 7 } } } }), 7);
	assert.equal(readInboxUnread({ counts: { folders: { inbox: { unread: 0 } } } }), 0);
	assert.equal(readInboxUnread({}), 0);
	assert.equal(readInboxUnread(null), 0);
});

test("isAllowedPermission libera só o que o web app usa", () => {
	assert.equal(isAllowedPermission("notifications"), true);
	assert.equal(isAllowedPermission("geolocation"), false);
	assert.equal(isAllowedPermission("openExternal"), false);
});

test("sanitizeBounds descarta posições fora da tela", () => {
	const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
	assert.deepEqual(sanitizeBounds({ x: 100, y: 100, width: 1200, height: 800 }, displays), { x: 100, y: 100, width: 1200, height: 800 });
	assert.deepEqual(sanitizeBounds({ x: 5000, y: 100, width: 1200, height: 800 }, displays), { width: 1200, height: 800 });
	assert.equal(sanitizeBounds({ width: 10, height: 10 }, displays), null);
	assert.equal(sanitizeBounds(null, displays), null);
});
