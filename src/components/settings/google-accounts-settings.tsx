"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Link2, Mail, RefreshCw, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { formatUserDate } from "@/lib/time/utils";
import type { GoogleAccount, GoogleAccountsResponse } from "./google-accounts-types";
import { accountStatusKey, connectOutcomeKey, disconnectGoogleAccount, loadGoogleAccounts, startGoogleConnection, syncGoogleAccount } from "./google-accounts-utils";

/**
 * Configurações > Contas Google: qualquer pessoa conecta a própria conta (Gmail ou Google
 * Workspace) pelo login do Google. Cada conta vira uma caixa dela, lida e enviada pela API do
 * Gmail. Vínculos feitos pelo administrador aparecem aqui só para consulta.
 */
export function GoogleAccountsSettings() {
	const { t } = useLanguage();
	const [data, setData] = useState<GoogleAccountsResponse | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	// O desfecho da conexão chega em ?conta=, posto por /api/oauth/google/callback.
	const outcome = connectOutcomeKey(useSearchParams().get("conta"));

	const refresh = useCallback(() => loadGoogleAccounts().then(setData).catch((err) => setError(err instanceof Error ? err.message : t("googleAccounts.loadFailed"))), [t]);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	// Enquanto alguma conta importa ou sincroniza, o estado é relido.
	const syncing = data?.accounts.some((account) => account.status === "syncing") ?? false;
	useEffect(() => {
		if (!syncing) return;
		const timer = window.setInterval(() => void refresh(), 5000);
		return () => window.clearInterval(timer);
	}, [syncing, refresh]);

	async function run(id: string, action: () => Promise<unknown>) {
		setBusy(id);
		setError(null);
		try {
			await action();
			await refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : t("googleAccounts.loadFailed"));
		} finally {
			setBusy(null);
		}
	}

	async function connect() {
		setBusy("connect");
		setError(null);
		try {
			window.location.assign(await startGoogleConnection());
		} catch (err) {
			setError(err instanceof Error ? err.message : t("googleAccounts.loadFailed"));
			setBusy(null);
		}
	}

	async function disconnect(account: GoogleAccount) {
		if (!(await confirmDestructive(t("googleAccounts.disconnectConfirm", { email: account.googleEmail })))) return;
		await run(account.id, () => disconnectGoogleAccount(account.id));
	}

	return (
		<section className="space-y-4">
			<div>
				<h1 className="text-xl font-semibold text-neutral-900">{t("googleAccounts.title")}</h1>
				<p className="mt-1 text-sm text-neutral-500">{t("googleAccounts.description")}</p>
			</div>

			{outcome ? <p className={`rounded-2xl p-3 text-sm ${outcome.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`} role="status">{t(outcome.key)}</p> : null}
			{error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}

			{!data ? (
				error ? null : <p className="text-sm text-neutral-500">{t("googleAccounts.loading")}</p>
			) : (
				<>
					{data.accounts.length === 0 ? (
						<p className="text-sm text-neutral-500">{t("googleAccounts.empty")}</p>
					) : (
						<ul className="divide-y divide-neutral-100 rounded-2xl bg-neutral-50">
							{data.accounts.map((account) => (
								<li key={account.id} className="flex flex-wrap items-center gap-3 p-4">
									<Mail className="h-5 w-5 shrink-0 text-neutral-500" />
									<div className="min-w-0 flex-1">
										<p className="flex items-center gap-2 truncate text-sm font-medium text-neutral-900">
											{account.googleEmail}
											<Badge variant={account.status === "active" ? "success" : "secondary"} className={account.status === "error" ? "bg-red-50 text-red-700" : undefined}>{t(accountStatusKey(account))}</Badge>
										</p>
										<p className="truncate text-sm text-neutral-500">
											{account.status === "error" && account.lastError
												? account.lastError
												: account.lastSyncAt
													? t("googleAccounts.lastSync", { date: formatUserDate(account.lastSyncAt, { dateStyle: "short", timeStyle: "short" }) })
													: account.selfService ? t("googleAccounts.neverSynced") : t("googleAccounts.managedByAdmin")}
										</p>
									</div>
									{account.selfService ? (
										<div className="flex gap-2">
											<Button variant="outline" size="sm" disabled={busy !== null || account.status === "syncing"} onClick={() => run(account.id, () => syncGoogleAccount(account.id))}>
												<RefreshCw className="h-4 w-4" />
												{t("googleAccounts.sync")}
											</Button>
											<Button variant="outline" size="sm" disabled={busy !== null} onClick={() => disconnect(account)}>
												<Trash2 className="h-4 w-4" />
												{t("googleAccounts.disconnect")}
											</Button>
										</div>
									) : (
										<span className="text-sm text-neutral-500">{t("googleAccounts.managedByAdmin")}</span>
									)}
								</li>
							))}
						</ul>
					)}

					{data.configured ? (
						<Button disabled={busy !== null} onClick={connect}>
							<Link2 className="h-4 w-4" />
							{t("googleAccounts.connect")}
						</Button>
					) : (
						<p className="text-sm text-neutral-500">{t("googleAccounts.unavailable")}</p>
					)}
				</>
			)}
		</section>
	);
}
