"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { authFetch } from "@/lib/auth/client";
import type { GoogleCalendarLinkSummary } from "@/lib/google-calendar/google-calendar-types";

type State = { configured: boolean; link: GoogleCalendarLinkSummary | null };

const queryKey = ["calendar", "google"];

async function callGoogleCalendar(method: "GET" | "POST" | "DELETE", fallbackError: string): Promise<State> {
	const response = await authFetch("/api/calendar/google", {
		method,
		headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
		body: method === "POST" ? JSON.stringify({ action: "sync" }) : undefined,
	});
	const data = await response.json().catch(() => ({})) as State & { error?: string };
	if (!response.ok) throw new Error(data.error || fallbackError);
	return { configured: data.configured, link: data.link };
}

/** The signed-in user's two-way sync with their Google Workspace calendar. */
export function GoogleCalendarDialog({ open, onOpenChange, onSynced }: { open: boolean; onOpenChange: (open: boolean) => void; onSynced: () => void }) {
	const { t, locale } = useLanguage();
	const qc = useQueryClient();
	const query = useQuery({
		queryKey,
		queryFn: async () => {
			const previous = qc.getQueryData<State>(queryKey);
			const next = await callGoogleCalendar("GET", t("calendar.google.failed"));
			// A sync just finished: the calendar behind the dialog shows what it brought.
			if (previous?.link?.status === "syncing" && next.link?.status !== "syncing") onSynced();
			return next;
		},
		enabled: open,
		// While a sync runs, follow it.
		refetchInterval: (current) => (current.state.data?.link?.status === "syncing" ? 5000 : false),
	});
	const mutation = useMutation({
		mutationFn: (method: "POST" | "DELETE") => callGoogleCalendar(method, t("calendar.google.failed")),
		onSuccess: (data, method) => {
			qc.setQueryData(queryKey, data);
			if (method === "POST") toast.success(t("calendar.google.started"));
		},
		onError: (error) => toast.error(error instanceof Error ? error.message : t("calendar.google.failed")),
	});
	const state = query.data ?? null;
	const pending = mutation.isPending;
	const run = (method: "POST" | "DELETE") => mutation.mutate(method);

	const link = state?.link ?? null;
	const statusLabel = link
		? { syncing: t("calendar.google.statusSyncing"), active: t("calendar.google.statusActive"), error: t("calendar.google.statusError"), disabled: t("calendar.google.statusDisabled") }[link.status]
		: "";
	const statusTone = link?.status === "error" ? "text-red-600" : link?.status === "active" ? "text-emerald-600" : "text-neutral-600";

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[calc(100vh-4rem)] w-[min(560px,calc(100vw-32px))] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{t("calendar.google.title")}</DialogTitle>
					<DialogDescription>{t("calendar.google.description")}</DialogDescription>
				</DialogHeader>
				{!state ? null : !state.configured ? (
					<p className="text-sm text-neutral-700">{t("calendar.google.notConfigured")}</p>
				) : !link ? (
					<p className="text-sm text-neutral-700">{t("calendar.google.notLinked")}</p>
				) : (
					<div className="space-y-4 text-sm text-neutral-700">
						<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
							<dt className="text-neutral-500">{t("calendar.google.account")}</dt>
							<dd className="min-w-0 break-all font-medium">{link.googleEmail}</dd>
							<dt className="text-neutral-500">{t("calendar.google.status")}</dt>
							<dd className={`font-medium ${statusTone}`}>{statusLabel}</dd>
						</dl>
						<p className="text-neutral-500">
							{link.lastSyncAt ? t("calendar.google.lastSync", { time: new Date(link.lastSyncAt).toLocaleString(locale) }) : t("calendar.google.never")}
						</p>
						{link.lastError && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{link.lastError}</p>}
						{link.status === "error" && <p className="text-neutral-500">{t("calendar.google.scopeHint")}</p>}
						<div className="flex flex-wrap gap-2">
							<Button disabled={pending} onClick={() => run("POST")}>
								{link.status === "disabled" ? t("calendar.google.turnOn") : t("calendar.google.syncNow")}
							</Button>
							{link.status !== "disabled" && (
								<Button variant="outline" disabled={pending} onClick={() => run("DELETE")}>{t("calendar.google.turnOff")}</Button>
							)}
						</div>
						{link.status !== "disabled" && <p className="text-xs text-neutral-500">{t("calendar.google.turnOffHint")}</p>}
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
