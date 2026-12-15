import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getEnv } from "@/lib/cloudflare";
import { ACCOUNTS_COOKIE, cookieOptions, rememberLogin } from "@/lib/auth/accounts";
import { recordAuthActivity } from "@/lib/auth/activity";
import { isLuweiFlowEntryConfigured, redeemLuweiFlowCode, resolveLuweiFlowUser } from "@/lib/auth/luwei-flow";
import { LUWEI_FLOW_CODE_PATTERN } from "@/lib/auth/luwei-flow-utils";
import { allowLoginAttempt } from "@/lib/auth/rate-limit";
import { createSession, SESSION_COOKIE } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Caminhos fixos, relativos à origem do pedido: nada do que chega na URL decide o destino. */
function leave(request: Request, path: "/login?flow=entrada" | "/login?flow=negado"): NextResponse {
	const response = NextResponse.redirect(new URL(path, request.url), 302);
	response.headers.set("Cache-Control", "no-store");
	response.headers.set("Referrer-Policy", "no-referrer");
	return response;
}

/**
 * Entrada pelo Luwei Flow: `GET /api/auth/luwei-flow/entrada?codigo=<43 caracteres>`.
 * Toda recusa leva à mesma tela de login, sem dizer o motivo.
 * A entrada aceita passa pela tela de login com `flow=entrada`, que troca o token guardado
 * no navegador pelo da sessão nova antes de abrir a caixa de entrada: o cliente web manda
 * esse token em todo pedido, e o de um login anterior valeria mais que o cookie novo.
 */
export async function GET(request: Request) {
	const env = getEnv();
	const codigo = new URL(request.url).searchParams.get("codigo") ?? "";
	if (!isLuweiFlowEntryConfigured(env) || !LUWEI_FLOW_CODE_PATTERN.test(codigo)) return leave(request, "/login?flow=negado");
	if (!(await allowLoginAttempt(env, request))) return leave(request, "/login?flow=negado");

	const identity = await redeemLuweiFlowCode(env, codigo);
	if (!identity) return leave(request, "/login?flow=negado");
	const user = await resolveLuweiFlowUser(env, identity);
	if (!user) return leave(request, "/login?flow=negado");

	const token = await createSession(env, user.id, { flowSessionId: identity.flowSessionId, flowEmpresaId: identity.empresaId });
	await recordAuthActivity(env, { action: "auth.luwei_flow_login", userId: user.id, request });

	const response = leave(request, "/login?flow=entrada");
	response.cookies.set(SESSION_COOKIE, token, cookieOptions());
	const jar = await cookies();
	await rememberLogin(env, response, jar.get(ACCOUNTS_COOKIE)?.value, token, jar.get(SESSION_COOKIE)?.value);
	return response;
}
