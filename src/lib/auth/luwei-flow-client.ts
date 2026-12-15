"use client";

import { clearClientSessionToken, setClientSessionToken } from "@/lib/auth/client";

/**
 * Depois da entrada pelo Luwei Flow o cookie já é o da sessão nova, mas o navegador pode
 * guardar o token de um login anterior, que o cliente web manda em todo pedido e que vale
 * mais que o cookie. Busca o token da sessão nova pelo mesmo caminho da troca de conta
 * (cookie httpOnly, mesma origem) e o guarda no lugar do antigo.
 *
 * Os pedidos saem sem `Authorization` de propósito: quem responde é o cookie novo.
 * Se a troca falhar, o token antigo é apagado e a sessão segue só pelo cookie.
 */
export async function syncLuweiFlowSession(userId: string): Promise<boolean> {
	try {
		const res = await fetch("/api/auth/switch", {
			method: "POST",
			credentials: "same-origin",
			cache: "no-store",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ userId }),
		});
		const data = (await res.json().catch(() => ({}))) as { token?: unknown };
		if (res.ok && typeof data.token === "string" && data.token) {
			setClientSessionToken(data.token);
			return true;
		}
	} catch {
		// cai na limpeza abaixo
	}
	clearClientSessionToken();
	return false;
}
