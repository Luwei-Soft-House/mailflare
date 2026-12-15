/**
 * Leitura das respostas da função `produto-acesso` do Luwei Flow (bilhete de entrada).
 * Só funções puras: quem chama o Flow é luwei-flow.ts. Qualquer resposta que não seja uma
 * confirmação explícita é lida como negação.
 */

export const LUWEI_FLOW_PRODUCT = "luwei-mail";
export const LUWEI_FLOW_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_REVERIFY_SECONDS = 60;
const MAX_REVERIFY_SECONDS = 900;

export type LuweiFlowResponse = { status: number; body: unknown } | null;

export type LuweiFlowIdentity = {
	flowUserId: string;
	/** E-mail confirmado no Flow, em minúsculas; serve só para o primeiro vínculo. */
	verifiedEmail: string | null;
	empresaId: string;
	flowSessionId: string;
};

/** `inactive` encerra a sessão; `unavailable` nega o pedido atual e mantém a sessão para a próxima tentativa. */
export type LuweiFlowVerification = "active" | "inactive" | "unavailable";

/** Intervalo de reverificação em milissegundos, limitado a 15 minutos. */
export const LUWEI_FLOW_REVERIFY_MS = MAX_REVERIFY_SECONDS * 1000;

export function clampReverifyMs(seconds: number): number {
	return Math.min(Math.max(seconds, MIN_REVERIFY_SECONDS), MAX_REVERIFY_SECONDS) * 1000;
}

/** O endereço da função precisa ser https; http só em loopback, para testes locais. */
export function isLuweiFlowAccessUrlAllowed(value: string | undefined): value is string {
	if (!value) return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	if (url.protocol === "https:") return true;
	return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

function isUuid(value: unknown): value is string {
	return typeof value === "string" && UUID_PATTERN.test(value);
}

export function parseLuweiFlowIdentity(response: LuweiFlowResponse): LuweiFlowIdentity | null {
	if (!response || response.status !== 200 || !response.body || typeof response.body !== "object") return null;
	const body = response.body as Record<string, unknown>;
	if (!isUuid(body.flow_user_id) || !isUuid(body.empresa_id) || !isUuid(body.flow_session_id)) return null;
	const email = body.email_verificado;
	if (email !== null && (typeof email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(email))) return null;
	return {
		flowUserId: body.flow_user_id.toLowerCase(),
		verifiedEmail: email === null ? null : email.trim().toLowerCase(),
		empresaId: body.empresa_id.toLowerCase(),
		flowSessionId: body.flow_session_id.toLowerCase(),
	};
}

export function parseLuweiFlowVerification(response: LuweiFlowResponse): LuweiFlowVerification {
	if (!response) return "unavailable";
	if (response.status === 401 || response.status === 403) return "inactive";
	if (response.status !== 200 || !response.body || typeof response.body !== "object") return "unavailable";
	const ativo = (response.body as Record<string, unknown>).ativo;
	if (typeof ativo !== "boolean") return "unavailable";
	return ativo ? "active" : "inactive";
}
