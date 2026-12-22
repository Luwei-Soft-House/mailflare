import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { cookieOptions } from "@/lib/auth/accounts";
import { getCurrentUser } from "@/lib/auth/cookies";
import { getEnv } from "@/lib/cloudflare";
import { exchangeGoogleOAuthCode, isGoogleOAuthConfigured } from "@/lib/gmail/oauth";
import { connectGoogleAccount } from "@/lib/gmail/oauth-connect";
import { GOOGLE_OAUTH_COOKIE, openGoogleOAuthState, sameNonce } from "@/lib/gmail/oauth-utils";

export const dynamic = "force-dynamic";

type Outcome = "conectada" | "negada" | "ocupada" | "corporativa" | "escopo" | "falhou";

/** Caminho fixo, relativo à origem do pedido: nada do que chega na URL decide o destino. */
function leave(request: Request, outcome: Outcome | null): NextResponse {
	const response = NextResponse.redirect(new URL(outcome ? `/settings/google?conta=${outcome}` : "/login", request.url), 303);
	response.headers.set("Cache-Control", "no-store");
	response.headers.set("Referrer-Policy", "no-referrer");
	response.cookies.set(GOOGLE_OAUTH_COOKIE, "", cookieOptions(0));
	return response;
}

/**
 * Retorno do consentimento Google: `GET /api/oauth/google/callback?state=…&code=…` (ou `error`).
 * O Google devolve o navegador ao Luwei Flow, dono do cliente OAuth, e a página de retorno do
 * Flow repassa para cá. O pedido só vale se o `state` foi assinado por este servidor, não
 * venceu, é da pessoa com sessão agora e carrega o nonce do cookie deste navegador — um link
 * de retorno montado por outra pessoa não conecta a conta dela na caixa de ninguém.
 */
export async function GET(request: Request) {
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return leave(request, null);
	if (!isGoogleOAuthConfigured(env)) return leave(request, "falhou");

	const params = new URL(request.url).searchParams;
	const state = await openGoogleOAuthState(env.LUWEI_FLOW_ACCESS_KEY, params.get("state"));
	const nonce = (await cookies()).get(GOOGLE_OAUTH_COOKIE)?.value;
	if (!state || state.userId !== user.id || !sameNonce(state.nonce, nonce)) return leave(request, "falhou");

	const code = params.get("code");
	if (!code) return leave(request, params.get("error") === "access_denied" ? "negada" : "falhou");
	if (code.length > 1024) return leave(request, "falhou");

	const tokens = await exchangeGoogleOAuthCode(env, code);
	if (!tokens) return leave(request, "falhou");
	const result = await connectGoogleAccount(env, user, tokens);
	if (result.ok) return leave(request, "conectada");
	const outcomes = { taken: "ocupada", hosted: "corporativa", scope: "escopo", google: "falhou" } as const;
	return leave(request, outcomes[result.reason]);
}
