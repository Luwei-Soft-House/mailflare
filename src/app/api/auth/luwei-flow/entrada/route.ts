import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { cookieOptions } from "@/lib/auth/accounts";
import { isLuweiFlowEntryConfigured, redeemLuweiFlowCode, resolveLuweiFlowUser } from "@/lib/auth/luwei-flow";
import { LUWEI_FLOW_PENDING_COOKIE, LUWEI_FLOW_PENDING_SECONDS, sealLuweiFlowPendingEntry } from "@/lib/auth/luwei-flow-pending";
import { LUWEI_FLOW_CODE_PATTERN } from "@/lib/auth/luwei-flow-utils";
import { allowLoginAttempt } from "@/lib/auth/rate-limit";

export const dynamic = "force-dynamic";

/** Caminhos fixos, relativos à origem do pedido: nada do que chega na URL decide o destino. */
function leave(request: Request, path: "/login?flow=entrada" | "/login?flow=negado"): NextResponse {
	const response = NextResponse.redirect(new URL(path, request.url), 303);
	response.headers.set("Cache-Control", "no-store");
	response.headers.set("Referrer-Policy", "no-referrer");
	return response;
}

/**
 * Entrada pelo Luwei Flow: `GET /api/auth/luwei-flow/entrada?codigo=<43 caracteres>`.
 * Toda recusa leva à mesma tela de login, sem dizer o motivo.
 *
 * Este pedido não abre sessão nem mexe na sessão que o navegador já tem. Ele troca o código,
 * guarda quem vai entrar num cookie assinado de 5 minutos e leva à tela de confirmação
 * (`/login?flow=entrada`); a sessão nasce em `POST /api/auth/luwei-flow/confirmar`, depois
 * de a pessoa ver a conta e aceitar. Um link de entrada vindo de outra pessoa não troca a
 * conta de ninguém sem esse aceite.
 */
export async function GET(request: Request) {
	return stageEntry(request, new URL(request.url).searchParams.get("codigo"), false);
}

export async function POST(request: Request) {
	if (request.headers.get("Origin") !== "https://luweiflow.com.br") return leave(request, "/login?flow=negado");
	const body = await request.formData().catch(() => null);
	return stageEntry(request, body?.get("codigo"), true);
}

async function stageEntry(request: Request, codigo: unknown, trustedOrigin: boolean) {
	const env = getEnv();
	if (!isLuweiFlowEntryConfigured(env) || typeof codigo !== "string" || !LUWEI_FLOW_CODE_PATTERN.test(codigo)) return leave(request, "/login?flow=negado");
	if (!(await allowLoginAttempt(env, request))) return leave(request, "/login?flow=negado");

	const identity = await redeemLuweiFlowCode(env, codigo);
	if (!identity) return leave(request, "/login?flow=negado");
	const user = await resolveLuweiFlowUser(env, identity);
	if (!user) return leave(request, "/login?flow=negado");

	const pending = await sealLuweiFlowPendingEntry(env.LUWEI_FLOW_ACCESS_KEY as string, {
		userId: user.id,
		flowSessionId: identity.flowSessionId,
		flowEmpresaId: identity.empresaId,
		...(trustedOrigin ? { autoConfirm: true } : {}),
	});
	const response = leave(request, "/login?flow=entrada");
	response.cookies.set(LUWEI_FLOW_PENDING_COOKIE, pending, cookieOptions(LUWEI_FLOW_PENDING_SECONDS));
	return response;
}
