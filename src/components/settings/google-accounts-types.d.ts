import type { GoogleAccountSummary } from "@/lib/gmail/oauth-connect";

export type GoogleAccount = GoogleAccountSummary;
export type GoogleAccountsResponse = { configured: boolean; accounts: GoogleAccount[] };
/** O desfecho que /api/oauth/google/callback põe em `?conta=`. */
export type GoogleConnectOutcome = "conectada" | "negada" | "ocupada" | "corporativa" | "escopo" | "falhou";
