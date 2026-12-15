"use client";

import { useEffect } from "react";
import { useLanguage } from "@/components/language-provider";
import { syncLuweiFlowSession } from "@/lib/auth/luwei-flow-client";

/** Passo final da entrada pelo Luwei Flow: acerta o token do navegador e abre a caixa de entrada. */
export function FlowHandoff({ userId }: { userId: string }) {
	const { t } = useLanguage();

	useEffect(() => {
		let cancelled = false;
		void syncLuweiFlowSession(userId).finally(() => {
			if (!cancelled) window.location.replace("/inbox");
		});
		return () => {
			cancelled = true;
		};
	}, [userId]);

	return (
		<div className="flex min-h-dvh items-center justify-center bg-[#f1f4fa] text-sm text-neutral-600" role="status">
			{t("auth.signingIn")}
		</div>
	);
}
