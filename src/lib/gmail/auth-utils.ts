import type { GoogleServiceAccount } from "./gmail-types";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";
export const GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
/** Google accepts assertions valid for at most an hour. */
const ASSERTION_LIFETIME_SECONDS = 3600;

/** Reads the service account key; throws a message an admin can act on. */
export function parseServiceAccount(json: string | undefined | null): GoogleServiceAccount {
	if (!json?.trim()) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not configured");
	let value: Record<string, unknown>;
	try {
		value = JSON.parse(json) as Record<string, unknown>;
	} catch {
		throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON");
	}
	const clientEmail = typeof value.client_email === "string" ? value.client_email.trim() : "";
	const privateKey = typeof value.private_key === "string" ? value.private_key : "";
	if (value.type !== undefined && value.type !== "service_account") throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not a service account key");
	if (!clientEmail || !privateKey.includes("PRIVATE KEY")) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON lacks client_email or private_key");
	return {
		clientEmail,
		privateKey,
		privateKeyId: typeof value.private_key_id === "string" ? value.private_key_id : null,
		tokenUri: typeof value.token_uri === "string" && value.token_uri.startsWith("https://") ? value.token_uri : GOOGLE_TOKEN_URI,
	};
}

export function base64UrlEncode(input: ArrayBuffer | Uint8Array | string): string {
	const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value: string): Uint8Array {
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
	const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

function pemToPkcs8(pem: string): ArrayBuffer {
	const body = pem
		.replace(/\\n/g, "\n")
		.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "")
		.replace(/-----END [A-Z ]*PRIVATE KEY-----/, "")
		.replace(/\s+/g, "");
	const binary = atob(body);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes.buffer;
}

/** The claim set of the JWT bearer assertion for impersonating `subject` (RFC 7523, Google's server-to-server flow). */
export function buildAssertionClaims(account: GoogleServiceAccount, subject: string, nowSeconds: number, scope = GMAIL_SCOPE) {
	return {
		iss: account.clientEmail,
		sub: subject,
		scope,
		aud: account.tokenUri,
		iat: nowSeconds,
		exp: nowSeconds + ASSERTION_LIFETIME_SECONDS,
	};
}

/** Signs a JWT with RS256 using Web Crypto, so it runs on Workers and Node alike. */
export async function signRs256Jwt(claims: Record<string, unknown>, privateKeyPem: string, keyId?: string | null): Promise<string> {
	const header = { alg: "RS256", typ: "JWT", ...(keyId ? { kid: keyId } : {}) };
	const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(claims))}`;
	const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(privateKeyPem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
	return `${signingInput}.${base64UrlEncode(signature)}`;
}

type CachedToken = { token: string; expiresAt: number };

/** Access tokens per impersonated user, kept until shortly before they expire. */
const tokenCache = new Map<string, CachedToken>();

export function clearGmailTokenCache(): void {
	tokenCache.clear();
}

/** Explains the token endpoint's refusals in terms of the setup steps in docs/google-workspace.md. */
export function describeTokenError(status: number, body: { error?: string; error_description?: string } | null, scope = GMAIL_SCOPE): string {
	const code = body?.error ?? "";
	if (code === "unauthorized_client") {
		return `Google refused the service account: authorise its Client ID for the ${scope} scope under domain-wide delegation in the Admin Console`;
	}
	if (code === "invalid_grant") {
		return `Google refused the impersonation (${body?.error_description ?? "invalid_grant"}): check that the address exists in Google Workspace and the server clock`;
	}
	return `Google token request failed (${status}${code ? `: ${code}` : ""})`;
}

/**
 * An access token impersonating `subject` for one scope. Each scope gets its own token, so a
 * scope the Admin Console has not authorised (Calendar, say) never breaks another (Gmail).
 */
export async function getGmailAccessToken(
	account: GoogleServiceAccount,
	subject: string,
	options: { fetch?: typeof fetch; now?: () => number; scope?: string } = {},
): Promise<string> {
	const now = options.now ?? Date.now;
	const scope = options.scope ?? GMAIL_SCOPE;
	const cacheKey = `${account.clientEmail}\n${subject.toLowerCase()}\n${scope}`;
	const cached = tokenCache.get(cacheKey);
	if (cached && cached.expiresAt - 60_000 > now()) return cached.token;

	const assertion = await signRs256Jwt(buildAssertionClaims(account, subject, Math.floor(now() / 1000), scope), account.privateKey, account.privateKeyId);
	const response = await (options.fetch ?? fetch)(account.tokenUri, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
	});
	const body = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
	if (!response.ok || !body?.access_token) throw new Error(describeTokenError(response.status, body, scope));
	tokenCache.set(cacheKey, { token: body.access_token, expiresAt: now() + (body.expires_in ?? 3600) * 1000 });
	return body.access_token;
}
