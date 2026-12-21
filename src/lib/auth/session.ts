import { and, eq, gt, ne } from "drizzle-orm";
import { revokeAllDeviceKeys } from "@/lib/auth/device-keys";
import { newId } from "@/lib/ids";
import { getDb } from "@/db";
import { sessions, users } from "@/db/schema";
import { verifyLuweiFlowSession } from "@/lib/auth/luwei-flow";
import { LUWEI_FLOW_REVERIFY_MS } from "@/lib/auth/luwei-flow-utils";

export const SESSION_COOKIE = "ep_session";
const SESSION_DAYS = 30;

export function generateSessionToken(): string {
	return newId("sess");
}

export async function hashSessionToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** `flow` marca a sessão aberta pelo Luwei Flow: ela só vale enquanto o Flow a confirmar. */
export async function createSession(
	env: CloudflareEnv,
	userId: string,
	flow?: { flowSessionId: string; flowEmpresaId: string },
): Promise<string> {
	const db = getDb(env);
	const token = generateSessionToken();
	const tokenHash = await hashSessionToken(token);
	const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);

	await db.insert(sessions).values({
		id: newId(),
		userId,
		tokenHash,
		expiresAt,
		...(flow ? { flowSessionId: flow.flowSessionId, flowEmpresaId: flow.flowEmpresaId, flowCheckedAt: new Date() } : {}),
	});
	await db.update(users).set({ lastSignInAt: new Date() }).where(eq(users.id, userId));

	return token;
}

export async function getUserFromSession(
	env: CloudflareEnv,
	token: string | undefined,
): Promise<typeof users.$inferSelect | null> {
	const session = await getSessionFromToken(env, token);
	if (!session) return null;
	// Same reason as below: `disabled` must be seen as soon as another admin writes it.
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const [user] = await db.select().from(users).where(eq(users.id, session.userId)).limit(1);
	return user ?? null;
}

export async function getSessionFromToken(
	env: CloudflareEnv,
	token: string | undefined,
): Promise<typeof sessions.$inferSelect | null> {
	if (!token) return null;
	// Authentication always reads the primary: a read-replica session could still honor a
	// session another device just revoked — no bookmark covers other clients' writes.
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const tokenHash = await hashSessionToken(token);
	const [session] = await db
		.select()
		.from(sessions)
		.where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
		.limit(1);
	if (!session) return null;
	if (session.flowSessionId && !(await isFlowSessionStillAllowed(env, session))) return null;
	return session;
}

/**
 * Sessão aberta pelo Luwei Flow: passado o intervalo, só continua com a confirmação do Flow.
 * Negada, é apagada; com o Flow fora do ar, o pedido é recusado e a sessão fica para a
 * próxima tentativa, para uma falha curta não derrubar todo mundo.
 *
 * Vale também para o que sai sem pedido da pessoa (notificações push): quem perdeu a
 * concessão e não voltou a usar o Mail não pode seguir recebendo assunto e remetente.
 */
export async function isFlowSessionStillAllowed(
	env: CloudflareEnv,
	session: Pick<typeof sessions.$inferSelect, "id" | "userId" | "flowSessionId" | "flowEmpresaId" | "flowCheckedAt">,
): Promise<boolean> {
	const checkedAt = session.flowCheckedAt?.getTime() ?? 0;
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const [owner] = await db.select({
		flowUserId: users.flowUserId,
		disabled: users.disabled,
		deletedAt: users.deletedAt,
		totpEnabled: users.totpEnabled,
	}).from(users).where(eq(users.id, session.userId)).limit(1);
	if (!owner?.flowUserId || owner.disabled || owner.deletedAt || owner.totpEnabled || !session.flowEmpresaId || !session.flowSessionId) {
		await db.delete(sessions).where(eq(sessions.id, session.id));
		return false;
	}
	if (Date.now() - checkedAt < LUWEI_FLOW_REVERIFY_MS) return true;
	const outcome = await verifyLuweiFlowSession(env, {
		flowUserId: owner.flowUserId,
		flowEmpresaId: session.flowEmpresaId,
		flowSessionId: session.flowSessionId,
	});
	if (outcome === "active") {
		await db.update(sessions).set({ flowCheckedAt: new Date() }).where(eq(sessions.id, session.id));
		return true;
	}
	if (outcome === "inactive") await db.delete(sessions).where(eq(sessions.id, session.id));
	return false;
}

/**
 * Quem pode abrir a conexão em tempo real e até quando ela vale sem nova consulta. A conexão
 * fica aberta por horas e não passa pelo servidor a cada aviso; para a sessão aberta pelo
 * Luwei Flow ela recebe um prazo, e quem a mantém fecha a conexão vencida. O cliente
 * reconecta sozinho, e a reconexão passa de novo pela reverificação acima.
 */
export async function getRealtimeAccess(
	env: CloudflareEnv,
	token: string | undefined,
	now = Date.now(),
): Promise<{ userId: string; until: number | null } | null> {
	const session = await getSessionFromToken(env, token);
	if (!session) return null;
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const [user] = await db.select({ id: users.id, disabled: users.disabled }).from(users).where(eq(users.id, session.userId)).limit(1);
	if (!user || user.disabled) return null;
	if (!session.flowSessionId) return { userId: user.id, until: null };
	// A linha foi lida antes de uma reverificação que acabou de passar: nesse caso o prazo conta de agora.
	const checkedAt = session.flowCheckedAt?.getTime() ?? 0;
	return { userId: user.id, until: (now - checkedAt < LUWEI_FLOW_REVERIFY_MS ? checkedAt : now) + LUWEI_FLOW_REVERIFY_MS };
}

export async function deleteSession(env: CloudflareEnv, token: string): Promise<void> {
	const db = getDb(env);
	const tokenHash = await hashSessionToken(token);
	await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

/**
 * Sign the user out everywhere, optionally keeping the session that made the
 * request. Used after a password change or reset and when MFA is switched on.
 */
/**
 * Signs the user out everywhere: every session (but `keepToken`'s) and every
 * mobile device key, so a password change or "sign out everywhere" also
 * disconnects the apps.
 */
export async function deleteUserSessions(env: CloudflareEnv, userId: string, keepToken?: string): Promise<void> {
	const db = getDb(env);
	await revokeAllDeviceKeys(env, userId);
	if (keepToken) {
		const keepHash = await hashSessionToken(keepToken);
		await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, keepHash)));
		return;
	}
	await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** The session token a request carries, from the Bearer header or the cookie. */
export function getSessionTokenFromRequestHeaders(request: Request): string | undefined {
	const authorization = request.headers.get("Authorization");
	if (authorization?.startsWith("Bearer ")) return authorization.slice(7).trim() || undefined;
	const cookie = request.headers.get("Cookie") ?? "";
	const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
	return match ? decodeURIComponent(match[1]) : undefined;
}
