import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getEnv } from "@/lib/cloudflare";
import { ACCOUNTS_COOKIE, cookieOptions, rememberLogin } from "@/lib/auth/accounts";
import { recordAuthActivity } from "@/lib/auth/activity";
import { getLuweiFlowPendingUser, isLuweiFlowEntryConfigured, verifyLuweiFlowSession } from "@/lib/auth/luwei-flow";
import { LUWEI_FLOW_PENDING_COOKIE, openLuweiFlowPendingEntry } from "@/lib/auth/luwei-flow-pending";
import { allowLoginAttempt } from "@/lib/auth/rate-limit";
import { createSession, SESSION_COOKIE } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Só a própria tela de confirmação chama estas rotas: o pedido tem de dizer a origem, e ela tem de ser esta. */
function fromThisOrigin(request: Request): boolean {
	const origin = request.headers.get("Origin");
	if (!origin) return false;
	try {
		return new URL(origin).origin === new URL(request.url).origin;
	} catch {
		return false;
	}
}

function answer(body: Record<string, unknown>, status: number): NextResponse {
	const response = NextResponse.json(body, { status });
	response.headers.set("Cache-Control", "no-store");
	// A entrada pendente vale para uma resposta só, aceita ou recusada.
	response.cookies.set(LUWEI_FLOW_PENDING_COOKIE, "", cookieOptions(0));
	return response;
}

/**
 * A pessoa viu a conta e aceitou: cria a sessão da entrada pelo Luwei Flow. O token volta no
 * corpo porque o cliente web o manda em todo pedido, como depois de um login por senha; sem
 * isso o token de um login anterior seguiria valendo mais que o cookie novo.
 */
export async function POST(request: Request) {
	if (!fromThisOrigin(request)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	const env = getEnv();
	const jar = await cookies();
	if (!isLuweiFlowEntryConfigured(env) || !(await allowLoginAttempt(env, request))) return answer({ error: "Denied" }, 403);

	const pending = await openLuweiFlowPendingEntry(env.LUWEI_FLOW_ACCESS_KEY, jar.get(LUWEI_FLOW_PENDING_COOKIE)?.value);
	// A tela diz qual conta mostrou. Se outra aba abriu outra entrada depois, o cookie já é de
	// outra conta: recusa sem apagar, porque a entrada da outra aba continua valendo.
	const body = (await request.json().catch(() => null)) as { userId?: unknown } | null;
	if (pending && body?.userId !== pending.userId) {
		const response = NextResponse.json({ error: "Denied" }, { status: 409 });
		response.headers.set("Cache-Control", "no-store");
		return response;
	}
	const user = pending ? await getLuweiFlowPendingUser(env, pending.userId) : null;
	if (!pending || !user?.flowUserId) return answer({ error: "Denied" }, 403);

	const verification = await verifyLuweiFlowSession(env, {
		flowUserId: user.flowUserId,
		flowEmpresaId: pending.flowEmpresaId,
		flowSessionId: pending.flowSessionId,
	});
	if (verification !== "active") return answer({ error: "Denied" }, verification === "inactive" ? 403 : 503);

	const token = await createSession(env, user.id, { flowSessionId: pending.flowSessionId, flowEmpresaId: pending.flowEmpresaId });
	await recordAuthActivity(env, { action: "auth.luwei_flow_login", userId: user.id, request });

	const response = answer({ ok: true, token, redirect: "/inbox" }, 200);
	response.cookies.set(SESSION_COOKIE, token, cookieOptions());
	await rememberLogin(env, response, jar.get(ACCOUNTS_COOKIE)?.value, token, jar.get(SESSION_COOKIE)?.value);
	return response;
}

/** A pessoa recusou: a entrada pendente some e a sessão que o navegador já tinha fica como estava. */
export async function DELETE(request: Request) {
	if (!fromThisOrigin(request)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
	return answer({ ok: true }, 200);
}
