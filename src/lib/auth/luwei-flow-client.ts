"use client";

import { setClientSessionToken } from "@/lib/auth/client";

/**
 * Confirma a entrada pelo Luwei Flow e guarda o token da sessão nova no lugar do que o
 * navegador tinha. O pedido sai sem `Authorization` de propósito: quem identifica a entrada
 * é o cookie httpOnly da entrada pendente, não a sessão antiga. Se a confirmação for
 * recusada, nada muda: a sessão anterior e o token dela seguem como estavam.
 */
export async function confirmLuweiFlowEntry(userId: string): Promise<boolean> {
	try {
		const res = await fetch("/api/auth/luwei-flow/confirmar", {
			method: "POST",
			credentials: "same-origin",
			cache: "no-store",
			headers: { "Content-Type": "application/json" },
			// A conta que a tela mostrou: o servidor recusa se a entrada pendente já for de outra.
			body: JSON.stringify({ userId }),
		});
		const data = (await res.json().catch(() => ({}))) as { token?: unknown };
		if (!res.ok || typeof data.token !== "string" || !data.token) return false;
		setClientSessionToken(data.token);
		return true;
	} catch {
		return false;
	}
}

export async function cancelLuweiFlowEntry(): Promise<void> {
	try {
		await fetch("/api/auth/luwei-flow/confirmar", { method: "DELETE", credentials: "same-origin", cache: "no-store" });
	} catch {
		// o cookie da entrada pendente expira sozinho em 5 minutos
	}
}
