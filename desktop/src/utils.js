"use strict";

/** Endereço do servidor. Pode ser trocado por LUWEI_MAIL_URL (homologação, testes). */
const DEFAULT_APP_URL = "https://mail.luwei.com.br";

function resolveAppUrl(value) {
	const raw = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_APP_URL;
	const url = new URL(raw);
	if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
		throw new Error(`LUWEI_MAIL_URL precisa usar https: ${raw}`);
	}
	return url.origin;
}

/** Só a origem do servidor roda dentro do app; o resto abre no navegador padrão. */
function isAppUrl(target, appOrigin) {
	try {
		return new URL(target).origin === appOrigin;
	} catch {
		return false;
	}
}

/** Links externos que podem ir para o sistema operacional. */
function isExternalOpenable(target) {
	try {
		const { protocol } = new URL(target);
		return protocol === "https:" || protocol === "http:" || protocol === "mailto:" || protocol === "tel:";
	} catch {
		return false;
	}
}

/** Extrai o total de não lidas da resposta de /api/messages/counts. */
function readInboxUnread(payload) {
	const unread = payload?.counts?.folders?.inbox?.unread;
	return Number.isInteger(unread) && unread > 0 ? unread : 0;
}

/** Permissões que o web app usa; qualquer outra é negada. */
const ALLOWED_PERMISSIONS = new Set([
	"notifications",
	"clipboard-read",
	"clipboard-sanitized-write",
	"fullscreen",
	"media",
	"display-capture",
]);

function isAllowedPermission(permission) {
	return ALLOWED_PERMISSIONS.has(permission);
}

/** Mantém a janela dentro de uma tela visível ao restaurar o tamanho salvo. */
function sanitizeBounds(saved, displays) {
	if (!saved || typeof saved !== "object") return null;
	const { x, y, width, height } = saved;
	if (![width, height].every((value) => Number.isFinite(value) && value >= 400)) return null;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return { width, height };
	const visible = displays.some(({ workArea: area }) =>
		x < area.x + area.width - 80 && x + width > area.x + 80 && y >= area.y - 20 && y < area.y + area.height - 80,
	);
	return visible ? { x, y, width, height } : { width, height };
}

module.exports = {
	DEFAULT_APP_URL,
	resolveAppUrl,
	isAppUrl,
	isExternalOpenable,
	readInboxUnread,
	isAllowedPermission,
	sanitizeBounds,
};
