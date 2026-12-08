import type { DomainProvisioningMode, GoogleOffboardingAction } from "./provisioning-types";

/** Quanto tempo vale o link de primeiro acesso enviado ao e-mail pessoal (72 h, para cobrir fim de semana). */
export const SETUP_LINK_HOURS = 72;

/**
 * Como uma caixa nasce neste domínio:
 * - `native`: o MX entrega aqui (Cloudflare, Resend ou SES); conta e caixa existem só no Mail.
 * - `google_workspace`: o MX continua no Google; a caixa espelha a conta Google pelo `gmail_links`.
 * - `unavailable`: o domínio não recebe por aqui e não há conta de serviço Google configurada.
 */
export function domainProvisioningMode(
	domain: { receivingProvider: string | null | undefined },
	gmailConfigured: boolean,
): DomainProvisioningMode {
	if (domain.receivingProvider && domain.receivingProvider !== "none") return "native";
	return gmailConfigured ? "google_workspace" : "unavailable";
}

export function normalizeAddress(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const address = value.trim().toLowerCase();
	const at = address.lastIndexOf("@");
	if (at <= 0 || at === address.length - 1 || /\s/.test(address)) return null;
	return address;
}

export function splitAddress(address: string): { localPart: string; hostname: string } {
	const at = address.lastIndexOf("@");
	return { localPart: address.slice(0, at), hostname: address.slice(at + 1) };
}

/** Nome e sobrenome que a Directory API exige, a partir do nome completo do colaborador. */
export function splitPersonName(name: string, fallback: string): { givenName: string; familyName: string } {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (!parts.length) return { givenName: fallback, familyName: fallback };
	if (parts.length === 1) return { givenName: parts[0], familyName: parts[0] };
	return { givenName: parts[0], familyName: parts.slice(1).join(" ") };
}

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

/** Senha aleatória forte; no Mail ninguém a conhece (o primeiro acesso é por link). */
export function randomPassword(length = 24, random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
	// Rejeição em vez de módulo: só bytes abaixo do maior múltiplo do alfabeto, para não enviesar.
	const limit = 256 - (256 % PASSWORD_ALPHABET.length);
	let out = "";
	while (out.length < length) {
		for (const byte of random(new Uint8Array(length))) {
			if (byte < limit && out.length < length) out += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length];
		}
	}
	// Garante as classes que o Google exige, sem depender da sorte do sorteio.
	return `${out}A7a`;
}

export function parseGoogleOffboardingAction(value: unknown): GoogleOffboardingAction {
	return value === "lock" || value === "suspend" ? value : "none";
}

/** IDs de caixas gravados na auditoria da suspensão, para devolvê-las ao reativar. */
export function mailboxIdsFromSuspensionMetadata(metadata: string | null | undefined): string[] {
	if (!metadata) return [];
	try {
		const parsed = JSON.parse(metadata) as { mailboxIds?: unknown };
		return Array.isArray(parsed.mailboxIds) ? parsed.mailboxIds.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
	} catch {
		return [];
	}
}
