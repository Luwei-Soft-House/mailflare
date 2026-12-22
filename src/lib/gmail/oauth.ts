import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { gmailLinks, gmailOauthTokens } from "@/db/schema";
import { LUWEI_FLOW_PRODUCT, isLuweiFlowAccessUrlAllowed } from "@/lib/auth/luwei-flow-utils";
import { isMissingTableError } from "@/lib/database-errors";
import { GmailApiError, GmailClient, type GmailClientOptions } from "./api";
import {
	type GoogleOAuthBrokerResponse,
	type GoogleOAuthTokens,
	decryptRefreshToken,
	encryptRefreshToken,
	newGoogleOAuthNonce,
	parseBrokerAuthorizeUrl,
	parseBrokerRefresh,
	parseBrokerTokens,
	sealGoogleOAuthState,
} from "./oauth-utils";

const REQUEST_TIMEOUT_MS = 10_000;

type OAuthEnv = Pick<CloudflareEnv, "LUWEI_FLOW_GOOGLE_URL" | "LUWEI_FLOW_ACCESS_KEY">;

/** Ligado quando a função `produto-google` do Flow e a chave do produto estão configuradas. */
export function isGoogleOAuthConfigured(env: OAuthEnv): boolean {
	return isLuweiFlowAccessUrlAllowed(env.LUWEI_FLOW_GOOGLE_URL) && (env.LUWEI_FLOW_ACCESS_KEY?.length ?? 0) >= 32;
}

async function callBroker(env: OAuthEnv, body: Record<string, unknown>): Promise<GoogleOAuthBrokerResponse> {
	if (!isGoogleOAuthConfigured(env)) return null;
	try {
		const response = await fetch(env.LUWEI_FLOW_GOOGLE_URL as string, {
			method: "POST",
			headers: { "Content-Type": "application/json", "x-luwei-produto-chave": env.LUWEI_FLOW_ACCESS_KEY as string },
			body: JSON.stringify({ ...body, produto: LUWEI_FLOW_PRODUCT }),
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		return { status: response.status, body: await response.json().catch(() => null) };
	} catch (error) {
		console.warn("Luwei Flow (conta Google) indisponível", error instanceof Error ? `${error.name}: ${error.message}` : "erro");
		return null;
	}
}

/** O endereço de consentimento do Google e o nonce a guardar no cookie; nulo quando o Flow não responde. */
export async function startGoogleOAuth(env: OAuthEnv, userId: string): Promise<{ url: string; nonce: string } | null> {
	if (!isGoogleOAuthConfigured(env)) return null;
	const nonce = newGoogleOAuthNonce();
	const estado = await sealGoogleOAuthState(env.LUWEI_FLOW_ACCESS_KEY as string, { userId, nonce });
	const url = parseBrokerAuthorizeUrl(await callBroker(env, { acao: "autorizar", estado }));
	return url ? { url, nonce } : null;
}

export async function exchangeGoogleOAuthCode(env: OAuthEnv, code: string): Promise<GoogleOAuthTokens | null> {
	return parseBrokerTokens(await callBroker(env, { acao: "trocar", codigo: code }));
}

const accessTokens = new Map<string, { token: string; expiresAt: number }>();

/** Guarda um token de acesso recém-emitido, para a primeira sincronização não pedir outro. */
export function rememberGoogleAccessToken(linkId: string, token: string, expiresInSeconds: number, now = Date.now()): void {
	accessTokens.set(linkId, { token, expiresAt: now + expiresInSeconds * 1000 });
}

async function readRefreshToken(env: CloudflareEnv, linkId: string): Promise<string | null | undefined> {
	try {
		const [row] = await getDb(env).select({ refreshToken: gmailOauthTokens.refreshToken }).from(gmailOauthTokens).where(eq(gmailOauthTokens.linkId, linkId)).limit(1);
		return row ? row.refreshToken : undefined;
	} catch (error) {
		if (isMissingTableError(error)) return undefined;
		throw error;
	}
}

/** Vínculos autorizados por OAuth; vazio antes da migração que cria a tabela. */
export async function listGoogleOAuthLinkIds(env: CloudflareEnv): Promise<Set<string>> {
	try {
		const rows = await getDb(env).select({ linkId: gmailOauthTokens.linkId }).from(gmailOauthTokens);
		return new Set(rows.map((row) => row.linkId));
	} catch (error) {
		if (isMissingTableError(error)) return new Set();
		throw error;
	}
}

export async function isGoogleOAuthLink(env: CloudflareEnv, linkId: string): Promise<boolean> {
	return (await readRefreshToken(env, linkId)) !== undefined;
}

/** Grava (ou troca) o refresh token cifrado do vínculo. */
export async function saveGoogleOAuthToken(env: CloudflareEnv, linkId: string, tokens: Pick<GoogleOAuthTokens, "refreshToken" | "scope">): Promise<void> {
	const refreshToken = await encryptRefreshToken(env.LUWEI_FLOW_ACCESS_KEY as string, tokens.refreshToken);
	const now = new Date();
	await getDb(env)
		.insert(gmailOauthTokens)
		.values({ linkId, refreshToken, scope: tokens.scope, createdAt: now, updatedAt: now })
		.onConflictDoUpdate({ target: gmailOauthTokens.linkId, set: { refreshToken, scope: tokens.scope, updatedAt: now } });
	accessTokens.delete(linkId);
}

/** O vínculo volta a usar a conta de serviço (o administrador vinculou de novo por delegação). */
export async function deleteGoogleOAuthToken(env: CloudflareEnv, linkId: string): Promise<void> {
	accessTokens.delete(linkId);
	try {
		await getDb(env).delete(gmailOauthTokens).where(eq(gmailOauthTokens.linkId, linkId));
	} catch (error) {
		if (!isMissingTableError(error)) throw error;
	}
}

/**
 * Token de acesso do vínculo OAuth, renovado pelo Flow. Acesso retirado no Google (ou token que
 * não abre com a chave atual) vira erro permanente: a pessoa conecta a conta de novo.
 */
async function oauthAccessToken(env: CloudflareEnv, linkId: string, storedToken: string | null, now = Date.now()): Promise<string> {
	const cached = accessTokens.get(linkId);
	if (cached && cached.expiresAt - 60_000 > now) return cached.token;
	const refreshToken = await decryptRefreshToken(env.LUWEI_FLOW_ACCESS_KEY, storedToken);
	if (!refreshToken) throw new GmailApiError("Google account authorisation can no longer be read; connect the account again", 401, "oauth_unreadable");
	const result = parseBrokerRefresh(await callBroker(env, { acao: "renovar", refresh_token: refreshToken }));
	if (result === "revoked") {
		accessTokens.delete(linkId);
		throw new GmailApiError("Google account access was withdrawn; connect the account again", 401, "oauth_revoked");
	}
	if (result === "unavailable") throw new Error("Google sign-in service is unavailable; the sync will try again");
	rememberGoogleAccessToken(linkId, result.accessToken, result.expiresInSeconds, now);
	return result.accessToken;
}

/**
 * O cliente Gmail de um vínculo: com o token OAuth da pessoa quando o vínculo tem um, senão
 * pela conta de serviço com delegação (o caminho de antes).
 */
export async function gmailClientForLink(env: CloudflareEnv, link: { id: string; googleEmail: string }, options?: GmailClientOptions): Promise<GmailClient> {
	const stored = await readRefreshToken(env, link.id);
	if (stored === undefined) return GmailClient.fromEnv(env, link.googleEmail, options);
	return GmailClient.withToken(() => oauthAccessToken(env, link.id, stored), link.googleEmail, options);
}

/** O mesmo, a partir do endereço Google (o envio só conhece o endereço). */
export async function gmailClientForAddress(env: CloudflareEnv, googleEmail: string, options?: GmailClientOptions): Promise<GmailClient> {
	const [link] = await getDb(env).select({ id: gmailLinks.id, googleEmail: gmailLinks.googleEmail }).from(gmailLinks).where(eq(gmailLinks.googleEmail, googleEmail)).limit(1);
	return link ? gmailClientForLink(env, link, options) : GmailClient.fromEnv(env, googleEmail, options);
}
