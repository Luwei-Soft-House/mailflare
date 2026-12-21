import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthGuard } from "@/components/auth/auth-guard";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";
import { getLuweiFlowPendingUser } from "@/lib/auth/luwei-flow";
import { LUWEI_FLOW_PENDING_COOKIE, openLuweiFlowPendingEntry } from "@/lib/auth/luwei-flow-pending";
import { getEnv } from "@/lib/cloudflare";
import { authPageMetadata } from "../auth-metadata";
import { FlowConfirm } from "./flow-confirm";
import { LoginClient } from "./login-client";

export const dynamic = "force-dynamic";

export const generateMetadata = () => authPageMetadata("auth.signIn");

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ add?: string; flow?: string }> }) {
	const params = await searchParams;
	const adding = params.add === "1";
	const flowEntry = params.flow === "entrada";
	const env = getEnv();
	if (!(await hasAdminAccount(env))) redirect("/setup");
	const cookieStore = await cookies();
	const user = await getUserFromSession(env, cookieStore.get(SESSION_COOKIE)?.value);
	const current = user && !user.disabled ? user : null;
	// Entrada pelo Luwei Flow à espera do aceite: mostra a conta antes de abrir a sessão,
	// tenha o navegador uma conta aberta ou não.
	if (flowEntry) {
		const pending = await openLuweiFlowPendingEntry(env.LUWEI_FLOW_ACCESS_KEY, cookieStore.get(LUWEI_FLOW_PENDING_COOKIE)?.value);
		const entering = pending ? await getLuweiFlowPendingUser(env, pending.userId) : null;
		if (entering && pending) {
			return <FlowConfirm autoConfirm={pending.autoConfirm === true} userId={entering.id} name={entering.name} email={entering.email} currentEmail={current && current.id !== entering.id ? current.email : null} />;
		}
	}
	if (current && !adding) redirect("/inbox");
	// A entrada foi recusada, ou o aceite passou do prazo: a pessoa cai aqui e ainda pode entrar com a senha.
	const flowDenied = params.flow === "negado" || flowEntry;

	return (
		<AuthGuard mode="public" allowAuthenticated={adding}>
			<LoginClient adding={adding} flowDenied={flowDenied} />
		</AuthGuard>
	);
}
