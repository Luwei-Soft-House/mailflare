import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { domains, mailboxes, users } from "@/db/schema";
import {
	isLuweiFlowAccessUrlAllowed,
	LUWEI_FLOW_PRODUCT,
	parseLuweiFlowIdentity,
	parseLuweiFlowVerification,
	type LuweiFlowIdentity,
	type LuweiFlowResponse,
	type LuweiFlowVerification,
} from "@/lib/auth/luwei-flow-utils";

/**
 * Entrada pelo Luwei Flow (bilhete de entrada). O Flow entrega um código de uso único ao
 * navegador; este servidor troca o código na função `produto-acesso` e recebe só a identidade.
 * Contrato: docs/luwei-flow-entrada.md.
 */

const REQUEST_TIMEOUT_MS = 8000;

type FlowEnv = Pick<CloudflareEnv, "LUWEI_FLOW_ACCESS_URL" | "LUWEI_FLOW_ACCESS_KEY">;

export function isLuweiFlowEntryConfigured(env: FlowEnv): boolean {
	return isLuweiFlowAccessUrlAllowed(env.LUWEI_FLOW_ACCESS_URL) && (env.LUWEI_FLOW_ACCESS_KEY?.length ?? 0) >= 32;
}

async function callFlow(env: FlowEnv, body: Record<string, unknown>): Promise<LuweiFlowResponse> {
	if (!isLuweiFlowEntryConfigured(env)) return null;
	try {
		const response = await fetch(env.LUWEI_FLOW_ACCESS_URL as string, {
			method: "POST",
			headers: { "Content-Type": "application/json", "x-luwei-produto-chave": env.LUWEI_FLOW_ACCESS_KEY as string },
			body: JSON.stringify({ ...body, produto: LUWEI_FLOW_PRODUCT }),
			// Workers só aceitam "follow" e "manual". Com "manual", um redirecionamento vira resposta 3xx, lida como negação.
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		let parsed: unknown = null;
		try {
			parsed = await response.json();
		} catch {
			parsed = null;
		}
		return { status: response.status, body: parsed };
	} catch (error) {
		console.warn("Luwei Flow indisponível", error instanceof Error ? `${error.name}: ${error.message}` : "erro");
		return null;
	}
}

/** Troca o código de uso único pela identidade. Nulo em qualquer resposta que não seja a confirmação. */
export async function redeemLuweiFlowCode(env: FlowEnv, codigo: string): Promise<LuweiFlowIdentity | null> {
	return parseLuweiFlowIdentity(await callFlow(env, { acao: "trocar", codigo }));
}

export async function verifyLuweiFlowSession(
	env: FlowEnv,
	session: { flowUserId: string; flowEmpresaId: string; flowSessionId: string },
): Promise<LuweiFlowVerification> {
	return parseLuweiFlowVerification(await callFlow(env, {
		acao: "verificar",
		flow_user_id: session.flowUserId,
		empresa_id: session.flowEmpresaId,
		flow_session_id: session.flowSessionId,
	}));
}

/**
 * A conta do Luwei Mail desta pessoa do Flow. Vale o vínculo já gravado; sem vínculo, o
 * primeiro é feito pelo e-mail confirmado no Flow: igual ao endereço de login de uma conta
 * ainda não vinculada ou, se nenhuma conta ativa tem esse login, igual ao endereço de uma
 * caixa pessoal de uma conta ainda não vinculada. Nunca cria conta e nunca troca um vínculo
 * existente.
 */
export async function resolveLuweiFlowUser(
	env: CloudflareEnv,
	identity: Pick<LuweiFlowIdentity, "flowUserId" | "verifiedEmail">,
): Promise<typeof users.$inferSelect | null> {
	// Leitura no primário: um vínculo recém-gravado ou uma conta recém-desativada tem de ser vista.
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const usable = (user: typeof users.$inferSelect | undefined) => (user && !user.disabled && !user.deletedAt && !user.totpEnabled ? user : null);

	const [linked] = await db.select().from(users).where(eq(users.flowUserId, identity.flowUserId)).limit(1);
	if (linked) return usable(linked);
	if (!identity.verifiedEmail) return null;

	const [byLogin] = await db.select().from(users).where(eq(users.email, identity.verifiedEmail)).limit(1);
	let candidate: typeof users.$inferSelect | undefined = byLogin;
	// Só uma conta desativada ou excluída com esse login deixa a busca seguir para a caixa: uma
	// conta ativa com o login decide sozinha, entrando ou sendo recusada.
	if (!candidate || candidate.disabled || candidate.deletedAt) candidate = await findPersonalMailboxOwner(db, identity.verifiedEmail);
	if (!candidate || !usable(candidate) || candidate.flowUserId) return null;
	try {
		// A condição `flow_user_id IS NULL` e o índice único decidem a corrida entre duas entradas.
		await db
			.update(users)
			.set({ flowUserId: identity.flowUserId })
			.where(and(eq(users.id, candidate.id), isNull(users.flowUserId)));
	} catch {
		return null;
	}
	const [after] = await db.select().from(users).where(eq(users.id, candidate.id)).limit(1);
	return after?.flowUserId === identity.flowUserId ? usable(after) : null;
}

/**
 * O dono da caixa pessoal cujo endereço principal é exatamente este. Quem tem o e-mail
 * confirmado no Flow controla o endereço; caixa compartilhada, alias e endereço de "todos os
 * domínios" não contam, porque não dizem de quem é a conta.
 */
async function findPersonalMailboxOwner(db: ReturnType<typeof getDb>, email: string): Promise<typeof users.$inferSelect | undefined> {
	const at = email.lastIndexOf("@");
	if (at <= 0) return undefined;
	const rows = await db
		.select({ user: users })
		.from(mailboxes)
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.innerJoin(users, eq(mailboxes.userId, users.id))
		.where(and(eq(mailboxes.localPart, email.slice(0, at)), eq(domains.hostname, email.slice(at + 1)), eq(mailboxes.type, "personal"), eq(mailboxes.disabled, false)))
		.limit(2);
	return rows.length === 1 ? rows[0].user : undefined;
}

/**
 * A conta que espera confirmação na tela de entrada. Relida no primário a cada passo: entre a
 * troca do código e o clique a conta pode ter sido desativada ou perdido o vínculo.
 */
export async function getLuweiFlowPendingUser(env: CloudflareEnv, userId: string): Promise<typeof users.$inferSelect | null> {
	const db = getDb({ DB: env.DB_PRIMARY ?? env.DB });
	const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
	return user && !user.disabled && !user.deletedAt && !user.totpEnabled && user.flowUserId ? user : null;
}
