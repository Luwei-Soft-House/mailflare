"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link2, Mail, RefreshCw, Trash2 } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { confirmDestructive } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import type { GmailLinkResponse, GoogleAccountCardProps } from "./types";
import { fetchGmailLink, linkGmailAccount, syncGmailAccount, unlinkGmailAccount } from "./utils";

/** Links the mailbox to a Google Workspace account read and sent through the Gmail API. */
export default function GoogleAccountCard({ mailboxId }: GoogleAccountCardProps) {
	const { t, locale } = useLanguage();
	const qc = useQueryClient();
	const [googleEmail, setGoogleEmail] = useState("");
	const queryKey = ["mailbox", mailboxId, "gmail"];

	const gmail = useQuery({
		queryKey,
		queryFn: () => fetchGmailLink(mailboxId),
		// While the first import or a sync runs, keep the status current.
		refetchInterval: (query) => (query.state.data?.link?.status === "syncing" ? 5000 : false),
	});
	const update = (data: GmailLinkResponse) => qc.setQueryData<GmailLinkResponse>(queryKey, (current) => ({ ...current, ...data }));

	const link = useMutation({
		mutationFn: () => linkGmailAccount(mailboxId, googleEmail.trim()),
		onSuccess: (data) => {
			setGoogleEmail("");
			update(data);
		},
	});
	const sync = useMutation({ mutationFn: () => syncGmailAccount(mailboxId), onSuccess: update });
	const unlink = useMutation({
		mutationFn: () => unlinkGmailAccount(mailboxId),
		onSuccess: () => update({ link: null }),
	});

	const current = gmail.data?.link ?? null;
	const statusLabel = current
		? current.status === "syncing"
			? current.phase === "initial" ? t("mailbox.google.statusImporting") : t("mailbox.google.statusSyncing")
			: current.status === "error" ? t("mailbox.google.statusError") : t("mailbox.google.statusActive")
		: "";
	const error = [link.error, sync.error, unlink.error].find((item) => item instanceof Error);

	return (
		<Card className="rounded-3xl border-0 bg-white p-6">
			<CardHeader className="py-0">
				<CardTitle>{t("mailbox.google.title")}</CardTitle>
				<CardDescription>{t("mailbox.google.description")}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4 pt-5">
				{gmail.isLoading && <Skeleton className="h-16 w-full rounded-2xl" />}
				{gmail.isError && (
					<p className="text-sm text-red-600">
						{gmail.error instanceof Error ? gmail.error.message : t("mailbox.google.loadFailed")}
					</p>
				)}
				{gmail.data && !gmail.data.configured && !current && (
					<p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-800">{t("mailbox.google.notConfigured")}</p>
				)}

				{current ? (
					<div className="space-y-3">
						<div className="flex items-center justify-between gap-3 rounded-2xl bg-neutral-50 px-4 py-3">
							<div className="flex min-w-0 items-center gap-2">
								<Mail className="h-4 w-4 shrink-0 text-neutral-400" />
								<div className="min-w-0">
									<p className="truncate no-font-mono text-sm font-medium text-neutral-900">{current.googleEmail}</p>
									<p className="truncate text-xs text-neutral-500">
										{current.lastSyncAt
											? t("mailbox.google.lastSync", { date: new Date(current.lastSyncAt).toLocaleString(locale) })
											: t("mailbox.google.neverSynced")}
									</p>
								</div>
							</div>
							<Badge
								variant={current.status === "active" ? "success" : "secondary"}
								className={current.status === "error" ? "bg-red-50 text-red-700" : undefined}
							>
								{statusLabel}
							</Badge>
						</div>
						{current.lastError && (
							<p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{current.lastError}</p>
						)}
						<div className="flex flex-wrap gap-2">
							<Button
								type="button"
								variant="outline"
								disabled={sync.isPending || current.status === "syncing"}
								onClick={() => sync.mutate()}
							>
								<RefreshCw className="h-4 w-4" />
								{sync.isPending || current.status === "syncing" ? t("mailbox.google.syncing") : t("mailbox.google.syncNow")}
							</Button>
							<Button
								type="button"
								variant="ghost"
								disabled={unlink.isPending}
								onClick={async () => {
									if (!await confirmDestructive(t("mailbox.google.unlinkConfirm", { address: current.googleEmail }))) return;
									unlink.mutate();
								}}
							>
								<Trash2 className="h-4 w-4 text-red-600" />
								{unlink.isPending ? t("mailbox.google.unlinking") : t("mailbox.google.unlink")}
							</Button>
						</div>
					</div>
				) : gmail.data ? (
					<form
						className="space-y-2"
						onSubmit={(event) => {
							event.preventDefault();
							if (googleEmail.trim()) link.mutate();
						}}
					>
						<Label htmlFor="google-email">{t("mailbox.google.emailLabel")}</Label>
						<div className="flex gap-2">
							<Input
								id="google-email"
								type="email"
								value={googleEmail}
								onChange={(event) => setGoogleEmail(event.target.value)}
								placeholder={t("mailbox.google.emailPlaceholder")}
								className="min-w-0 flex-1"
								disabled={link.isPending || !gmail.data.configured}
							/>
							<Button type="submit" disabled={!googleEmail.trim() || link.isPending || !gmail.data.configured}>
								<Link2 className="h-4 w-4" />
								{link.isPending ? t("mailbox.google.linking") : t("mailbox.google.link")}
							</Button>
						</div>
						<p className="text-xs text-neutral-500">{t("mailbox.google.linkHint")}</p>
					</form>
				) : null}

				{error instanceof Error && <p className="text-sm text-red-600">{error.message}</p>}
			</CardContent>
		</Card>
	);
}
