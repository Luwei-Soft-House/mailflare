"use client";

import { useState } from "react";
import { LockKeyhole } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updatePassword } from "@/components/settings/utils";
import { fetchSessionInfo } from "@/hooks/use-current-user";

/** Troca obrigatória da senha definida pelo administrador, no primeiro acesso. */
export function ChangePasswordClient() {
	const { t } = useLanguage();
	const [current, setCurrent] = useState("");
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (password !== confirm) {
			setError(t("auth.reset.mismatch"));
			return;
		}
		if (password === current) {
			setError(t("auth.forceChange.sameAsCurrent"));
			return;
		}
		setLoading(true);
		setError(null);
		try {
			await updatePassword(current, password);
			// Atualiza a sessão em cache antes de sair, para o guard não trazer a pessoa de volta.
			await fetchSessionInfo({ fresh: true }).catch(() => null);
			window.location.assign("/inbox");
		} catch (caught) {
			setError(caught instanceof Error ? caught.message : t("auth.reset.failed"));
		} finally {
			setLoading(false);
		}
	}

	return (
		<AuthShell icon={LockKeyhole} title={t("auth.forceChange.title")} description={t("auth.forceChange.description")}>
			<form onSubmit={onSubmit} className="space-y-4">
				<div className="space-y-2">
					<Label htmlFor="currentPassword">{t("auth.forceChange.current")}</Label>
					<Input id="currentPassword" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
				</div>
				<div className="space-y-2">
					<Label htmlFor="newPassword">{t("auth.reset.newPassword")}</Label>
					<Input id="newPassword" type="password" autoComplete="new-password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required />
				</div>
				<div className="space-y-2">
					<Label htmlFor="confirmPassword">{t("auth.reset.confirm")}</Label>
					<Input id="confirmPassword" type="password" autoComplete="new-password" minLength={8} value={confirm} onChange={(event) => setConfirm(event.target.value)} required />
				</div>
				{error && <p role="alert" className="text-sm text-red-600">{error}</p>}
				<Button type="submit" className="w-full" disabled={loading}>
					{loading ? t("common.saving") : t("auth.forceChange.submit")}
				</Button>
			</form>
		</AuthShell>
	);
}
