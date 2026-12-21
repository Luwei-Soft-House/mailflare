/**
 * Entrada pelo Luwei Flow à espera da confirmação da pessoa. Depois de trocar o código, o
 * servidor ainda não abre sessão: guarda neste cookie quem vai entrar e só cria a sessão
 * quando a pessoa confirma na tela. Assim, um link de entrada aberto por engano (ou enviado
 * por outra pessoa) nunca troca a conta do navegador sem que a conta apareça e seja aceita.
 *
 * O valor é `carga.assinatura`: a carga em base64url e um HMAC-SHA-256 com chave derivada da
 * chave do produto. O cookie é httpOnly; a assinatura impede que alguém monte um à mão.
 */

export const LUWEI_FLOW_PENDING_COOKIE = "ep_flow_entry";
export const LUWEI_FLOW_PENDING_SECONDS = 300;

export type LuweiFlowPendingEntry = { userId: string; flowSessionId: string; flowEmpresaId: string; autoConfirm?: true };

const CONTEXT = "luwei-mail:entrada-pendente:v1";
const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
	try {
		const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return null;
	}
}

async function signingKey(accessKey: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", encoder.encode(`${CONTEXT}:${accessKey}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function sealLuweiFlowPendingEntry(accessKey: string, entry: LuweiFlowPendingEntry, now = Date.now()): Promise<string> {
	const payload = toBase64Url(encoder.encode(JSON.stringify({
		u: entry.userId,
		s: entry.flowSessionId,
		e: entry.flowEmpresaId,
		a: entry.autoConfirm === true,
		x: now + LUWEI_FLOW_PENDING_SECONDS * 1000,
	})));
	const signature = await crypto.subtle.sign("HMAC", await signingKey(accessKey), encoder.encode(payload));
	return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Nulo quando o valor falta, foi alterado, foi assinado com outra chave ou passou do prazo. */
export async function openLuweiFlowPendingEntry(
	accessKey: string | undefined,
	value: string | undefined,
	now = Date.now(),
): Promise<LuweiFlowPendingEntry | null> {
	if (!accessKey || !value) return null;
	const [payload, signature, ...rest] = value.split(".");
	const signatureBytes = signature ? fromBase64Url(signature) : null;
	if (!payload || !signatureBytes || rest.length > 0) return null;
	const valid = await crypto.subtle.verify("HMAC", await signingKey(accessKey), signatureBytes as BufferSource, encoder.encode(payload));
	if (!valid) return null;
	try {
		const bytes = fromBase64Url(payload);
		const data = bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>) : null;
		if (!data || typeof data.u !== "string" || typeof data.s !== "string" || typeof data.e !== "string") return null;
		if (typeof data.x !== "number" || data.x <= now) return null;
		return { userId: data.u, flowSessionId: data.s, flowEmpresaId: data.e, ...(data.a === true ? { autoConfirm: true } : {}) };
	} catch {
		return null;
	}
}
