/**
 * Conta Google conectada pelo login da própria pessoa (OAuth), usando o cliente OAuth do Luwei
 * Flow: a função `produto-google` do Flow monta o consentimento, troca o código e renova o token
 * de acesso; o Luwei Mail nunca vê o segredo do cliente. Aqui ficam só as funções puras: o
 * `state` assinado do pedido, a cifra do refresh token e a leitura das respostas do Flow.
 * Quem chama o Flow e o banco é oauth.ts. Ver docs/google-oauth.md.
 */

export const GOOGLE_OAUTH_COOKIE = "ep_google_oauth";
export const GOOGLE_OAUTH_STATE_SECONDS = 600;

const STATE_CONTEXT = "luwei-mail:google-oauth:estado:v1";
const TOKEN_CONTEXT = "luwei-mail:google-oauth:token:v1";
const TOKEN_VERSION = "v1";
const encoder = new TextEncoder();

export type GoogleOAuthState = { userId: string; nonce: string };
export type GoogleOAuthTokens = { accessToken: string; refreshToken: string; expiresInSeconds: number; scope: string };
export type GoogleOAuthBrokerResponse = { status: number; body: unknown } | null;

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
	try {
		const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return null;
	}
}

/** 32 bytes aleatórios em base64url: o valor do cookie que amarra o retorno ao navegador que pediu. */
export function newGoogleOAuthNonce(): string {
	return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function stateKey(accessKey: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", encoder.encode(`${STATE_CONTEXT}:${accessKey}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** `carga.assinatura` (base64url): quem pediu, o nonce do cookie e o prazo, com HMAC-SHA-256. */
export async function sealGoogleOAuthState(accessKey: string, state: GoogleOAuthState, now = Date.now()): Promise<string> {
	const payload = toBase64Url(encoder.encode(JSON.stringify({ u: state.userId, n: state.nonce, x: now + GOOGLE_OAUTH_STATE_SECONDS * 1000 })));
	const signature = await crypto.subtle.sign("HMAC", await stateKey(accessKey), encoder.encode(payload));
	return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Nulo quando o valor falta, foi alterado, foi assinado com outra chave ou passou do prazo. */
export async function openGoogleOAuthState(accessKey: string | undefined, value: string | null | undefined, now = Date.now()): Promise<GoogleOAuthState | null> {
	if (!accessKey || !value) return null;
	const [payload, signature, ...rest] = value.split(".");
	const signatureBytes = signature ? fromBase64Url(signature) : null;
	if (!payload || !signatureBytes || rest.length > 0) return null;
	const valid = await crypto.subtle.verify("HMAC", await stateKey(accessKey), signatureBytes as BufferSource, encoder.encode(payload));
	if (!valid) return null;
	try {
		const bytes = fromBase64Url(payload);
		const data = bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>) : null;
		if (!data || typeof data.u !== "string" || typeof data.n !== "string" || typeof data.x !== "number" || data.x <= now) return null;
		return { userId: data.u, nonce: data.n };
	} catch {
		return null;
	}
}

/** Comparação em tempo constante do nonce do `state` com o do cookie. */
export function sameNonce(a: string, b: string | undefined): boolean {
	if (!b || a.length !== b.length) return false;
	let diff = 0;
	for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
	return diff === 0;
}

async function tokenKey(accessKey: string): Promise<CryptoKey> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${TOKEN_CONTEXT}:${accessKey}`));
	return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** AES-256-GCM com chave derivada da chave do produto; `v1.<iv>.<cifra>` em base64url. */
export async function encryptRefreshToken(accessKey: string, refreshToken: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(accessKey), encoder.encode(refreshToken));
	return `${TOKEN_VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

/** Nulo quando o valor não é nosso ou a chave do produto mudou: a conta precisa ser conectada de novo. */
export async function decryptRefreshToken(accessKey: string | undefined, value: string | null | undefined): Promise<string | null> {
	if (!accessKey || !value) return null;
	const [version, ivPart, cipherPart, ...rest] = value.split(".");
	const iv = ivPart ? fromBase64Url(ivPart) : null;
	const cipher = cipherPart ? fromBase64Url(cipherPart) : null;
	if (version !== TOKEN_VERSION || !iv || iv.byteLength !== 12 || !cipher || rest.length > 0) return null;
	try {
		const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, await tokenKey(accessKey), cipher as BufferSource);
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

/** O endereço de consentimento só vale se for do Google. */
export function parseBrokerAuthorizeUrl(response: GoogleOAuthBrokerResponse): string | null {
	if (!response || response.status !== 200 || !response.body || typeof response.body !== "object") return null;
	const url = (response.body as Record<string, unknown>).url;
	if (typeof url !== "string") return null;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" && parsed.hostname === "accounts.google.com" ? parsed.toString() : null;
	} catch {
		return null;
	}
}

export function parseBrokerTokens(response: GoogleOAuthBrokerResponse): GoogleOAuthTokens | null {
	if (!response || response.status !== 200 || !response.body || typeof response.body !== "object") return null;
	const body = response.body as Record<string, unknown>;
	if (typeof body.access_token !== "string" || !body.access_token || typeof body.refresh_token !== "string" || !body.refresh_token) return null;
	return {
		accessToken: body.access_token,
		refreshToken: body.refresh_token,
		expiresInSeconds: typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600,
		scope: typeof body.scope === "string" ? body.scope : "",
	};
}

/** `revoked`: o Google recusou o refresh token (acesso retirado); `unavailable`: tentar de novo depois. */
export type BrokerRefresh = { accessToken: string; expiresInSeconds: number } | "revoked" | "unavailable";

export function parseBrokerRefresh(response: GoogleOAuthBrokerResponse): BrokerRefresh {
	if (!response) return "unavailable";
	if (response.status === 403) return "revoked";
	if (response.status !== 200 || !response.body || typeof response.body !== "object") return "unavailable";
	const body = response.body as Record<string, unknown>;
	if (typeof body.access_token !== "string" || !body.access_token) return "unavailable";
	return { accessToken: body.access_token, expiresInSeconds: typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600 };
}

/** A conta precisa do escopo de leitura e alteração; sem ele a sincronização falharia depois. */
export function hasGmailScope(scope: string): boolean {
	const granted = scope.split(/\s+/);
	return granted.includes("https://www.googleapis.com/auth/gmail.modify") || granted.includes("https://mail.google.com/");
}

/** `pessoa@dominio` em minúsculas, separado; nulo quando não é um endereço simples. */
export function splitGoogleAddress(email: string): { localPart: string; hostname: string } | null {
	const match = /^([a-z0-9._%+-]{1,64})@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/.exec(email.trim().toLowerCase());
	return match ? { localPart: match[1], hostname: match[2] } : null;
}
