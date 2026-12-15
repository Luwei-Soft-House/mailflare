"use client";

import { useState } from "react";
import { ShieldCheck } from "@/components/icons";
import { AuthShell } from "@/components/auth/auth-shell";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { cancelLuweiFlowEntry, confirmLuweiFlowEntry } from "@/lib/auth/luwei-flow-client";

/**
 * Último passo da entrada pelo Luwei Flow: mostra a conta e só abre a sessão no clique.
 * `currentEmail` é a conta que este navegador já tem aberta, quando é outra.
 */
export function FlowConfirm({ userId, name, email, currentEmail }: { userId: string; name: string; email: string; currentEmail: string | null }) {
	const { t } = useLanguage();
	const [busy, setBusy] = useState(false);

	async function onConfirm() {
		setBusy(true);
		window.location.replace((await confirmLuweiFlowEntry(userId)) ? "/inbox" : "/login?flow=negado");
	}

	async function onCancel() {
		setBusy(true);
		await cancelLuweiFlowEntry();
		window.location.replace(currentEmail ? "/inbox" : "/login");
	}

	return (
		<AuthShell icon={ShieldCheck} title={t("auth.luweiFlowConfirmTitle")} description={t("auth.luweiFlowConfirmDescription")}>
			<div className="space-y-5">
				<div className="rounded-2xl border border-neutral-200 bg-neutral-50 px-5 py-4">
					<p className="truncate text-base font-semibold text-neutral-950">{name}</p>
					<p className="truncate text-sm text-neutral-600">{email}</p>
				</div>
				{currentEmail && (
					<p className="text-sm leading-6 text-neutral-600" role="note">
						{t("auth.luweiFlowConfirmSwitch", { email: currentEmail })}
					</p>
				)}
				<Button type="button" className="h-11 w-full rounded-full px-6 active:scale-[0.98]" disabled={busy} onClick={onConfirm}>
					{busy ? t("auth.signingIn") : t("common.continue")}
				</Button>
				<Button type="button" variant="outline" className="h-11 w-full rounded-full px-6" disabled={busy} onClick={onCancel}>
					{t("common.cancel")}
				</Button>
			</div>
		</AuthShell>
	);
}
