/** Código de fechamento da conexão cujo prazo de reverificação venceu (faixa 4000–4999, de uso da aplicação). */
export const REALTIME_RECHECK_CLOSE_CODE = 4401;

/** `until` só existe na conexão de sessão aberta pelo Luwei Flow. */
export function isRealtimeAccessOverdue(until: number | null | undefined, now = Date.now()): boolean {
	return typeof until === "number" && now >= until;
}
