import { NextResponse } from "next/server";
import { ensureGoogleCalendarLinks } from "@/lib/google-calendar/sync";
import { getGmailLink, isGmailConfigured, linkMailboxToGmail, requestGmailSync, toGmailLinkSummary, unlinkMailboxFromGmail } from "./links";

const noStore = { "Cache-Control": "no-store" };

/** Shared by the session route (/api/mailboxes/[id]/gmail) and the admin API (/api/v1/mailboxes/[id]/gmail). */
export async function gmailLinkGet(env: CloudflareEnv, mailboxId: string): Promise<Response> {
	const link = await getGmailLink(env, mailboxId);
	return NextResponse.json({ configured: isGmailConfigured(env), link: link ? toGmailLinkSummary(link) : null }, { headers: noStore });
}

/** `{ action: "link", googleEmail }` links (or relinks) the mailbox; `{ action: "sync" }` queues a sync now. */
export async function gmailLinkPost(env: CloudflareEnv, request: Request, mailboxId: string, actorUserId: string): Promise<Response> {
	const body = (await request.json().catch(() => ({}))) as { action?: unknown; googleEmail?: unknown };
	if (body.action === "sync") {
		const result = await requestGmailSync(env, mailboxId);
		if (!result.link) return NextResponse.json({ error: "This mailbox is not linked to a Google account" }, { status: 404 });
		return NextResponse.json(result, { headers: noStore });
	}
	if (body.action !== "link") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
	if (!isGmailConfigured(env)) {
		return NextResponse.json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON is not configured on this server" }, { status: 400 });
	}
	const result = await linkMailboxToGmail(env, { mailboxId, googleEmail: body.googleEmail, actorUserId });
	if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
	// The owner's Google Calendar follows the account of their own mailbox; the cron would start it too.
	await ensureGoogleCalendarLinks(env).catch((error) => console.error("Google Calendar link could not be started", error));
	return NextResponse.json({ configured: true, link: result.link }, { headers: noStore });
}

export async function gmailLinkDelete(env: CloudflareEnv, mailboxId: string): Promise<Response> {
	const removed = await unlinkMailboxFromGmail(env, mailboxId);
	if (!removed) return NextResponse.json({ error: "This mailbox is not linked to a Google account" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
