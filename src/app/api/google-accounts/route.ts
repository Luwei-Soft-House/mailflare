import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { cookieOptions } from "@/lib/auth/accounts";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { isGoogleOAuthConfigured, startGoogleOAuth } from "@/lib/gmail/oauth";
import { listGoogleAccounts } from "@/lib/gmail/oauth-connect";
import { GOOGLE_OAUTH_COOKIE, GOOGLE_OAUTH_STATE_SECONDS } from "@/lib/gmail/oauth-utils";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

/** As contas Google da pessoa e se a conexão pelo login do Google está disponível neste servidor. */
export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	return NextResponse.json({ configured: isGoogleOAuthConfigured(env), accounts: await listGoogleAccounts(env, auth.user.id) }, { headers: noStore });
}

/**
 * Começa a conexão: devolve o endereço de consentimento do Google. Qualquer pessoa com sessão
 * pode conectar a própria conta; o retorno chega em /api/oauth/google/callback.
 */
export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	if (!isGoogleOAuthConfigured(env)) return NextResponse.json({ error: "Google sign-in is not set up on this server" }, { status: 400 });
	const started = await startGoogleOAuth(env, auth.user.id);
	if (!started) return NextResponse.json({ error: "Google sign-in is unavailable right now" }, { status: 502 });
	const response = NextResponse.json({ url: started.url }, { headers: noStore });
	response.cookies.set(GOOGLE_OAUTH_COOKIE, started.nonce, cookieOptions(GOOGLE_OAUTH_STATE_SECONDS));
	return response;
}
