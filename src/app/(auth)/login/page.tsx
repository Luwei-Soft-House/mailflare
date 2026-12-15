import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthGuard } from "@/components/auth/auth-guard";
import { hasAdminAccount } from "@/lib/auth/setup";
import { getUserFromSession, SESSION_COOKIE } from "@/lib/auth/session";
import { getEnv } from "@/lib/cloudflare";
import { authPageMetadata } from "../auth-metadata";
import { FlowHandoff } from "./flow-handoff";
import { LoginClient } from "./login-client";

export const dynamic = "force-dynamic";

export const generateMetadata = () => authPageMetadata("auth.signIn");

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ add?: string; flow?: string }> }) {
	const params = await searchParams;
	const adding = params.add === "1";
	// A entrada pelo Luwei Flow foi recusada: a pessoa cai aqui e ainda pode entrar com a senha.
	// `entrada` sem sessão válida (cookie recusado pelo navegador, sessão já derrubada) também é recusa.
	const flowEntry = params.flow === "entrada";
	const flowDenied = params.flow === "negado" || flowEntry;
	const env = getEnv();
	if (!(await hasAdminAccount(env))) redirect("/setup");
	const cookieStore = await cookies();
	const user = await getUserFromSession(env, cookieStore.get(SESSION_COOKIE)?.value);
	// Entrada pelo Luwei Flow aceita: acerta o token do navegador antes de abrir a caixa de entrada.
	if (user && !user.disabled && flowEntry) return <FlowHandoff userId={user.id} />;
	if (user && !user.disabled && !adding) redirect("/inbox");

	return (
		<AuthGuard mode="public" allowAuthenticated={adding}>
			<LoginClient adding={adding} flowDenied={flowDenied} />
		</AuthGuard>
	);
}
