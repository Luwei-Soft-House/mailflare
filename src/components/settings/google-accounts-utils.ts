import { authFetch } from "@/lib/auth/client";
import type { TranslationKey } from "@/lib/i18n/types";
import type { GoogleAccount, GoogleAccountsResponse, GoogleConnectOutcome } from "./google-accounts-types";

async function readError(res: Response, fallback: string): Promise<never> {
	const data = (await res.json().catch(() => ({}))) as { error?: string };
	throw new Error(data.error ?? fallback);
}

export async function loadGoogleAccounts(): Promise<GoogleAccountsResponse> {
	const res = await authFetch("/api/google-accounts");
	if (!res.ok) return readError(res, "Failed to load Google accounts");
	return (await res.json()) as GoogleAccountsResponse;
}

/** O endereço de consentimento do Google para onde o navegador deve seguir. */
export async function startGoogleConnection(): Promise<string> {
	const res = await authFetch("/api/google-accounts", { method: "POST" });
	if (!res.ok) return readError(res, "Failed to start the Google connection");
	const data = (await res.json()) as { url?: string };
	if (!data.url) throw new Error("Failed to start the Google connection");
	return data.url;
}

export async function syncGoogleAccount(id: string): Promise<GoogleAccount["status"] | null> {
	const res = await authFetch(`/api/google-accounts/${encodeURIComponent(id)}`, { method: "POST" });
	if (!res.ok) return readError(res, "Failed to sync the Google account");
	return ((await res.json()) as { link?: { status: GoogleAccount["status"] } }).link?.status ?? null;
}

export async function disconnectGoogleAccount(id: string): Promise<void> {
	const res = await authFetch(`/api/google-accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (!res.ok) return readError(res, "Failed to disconnect the Google account");
}

const OUTCOME_KEYS: Record<GoogleConnectOutcome, TranslationKey> = {
	conectada: "googleAccounts.result.connected",
	negada: "googleAccounts.result.denied",
	ocupada: "googleAccounts.result.taken",
	corporativa: "googleAccounts.result.hosted",
	escopo: "googleAccounts.result.scope",
	falhou: "googleAccounts.result.failed",
};

/** A mensagem do desfecho da conexão, ou nulo quando `?conta=` falta ou não é um valor conhecido. */
export function connectOutcomeKey(value: string | null): { key: TranslationKey; ok: boolean } | null {
	if (!value || !Object.prototype.hasOwnProperty.call(OUTCOME_KEYS, value)) return null;
	return { key: OUTCOME_KEYS[value as GoogleConnectOutcome], ok: value === "conectada" };
}

export function accountStatusKey(account: Pick<GoogleAccount, "status" | "phase">): TranslationKey {
	if (account.status === "syncing") return account.phase === "initial" ? "mailbox.google.statusImporting" : "mailbox.google.statusSyncing";
	return account.status === "error" ? "mailbox.google.statusError" : "mailbox.google.statusActive";
}
