import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { disableGoogleCalendarLink, getGoogleCalendarLink, startGoogleCalendarSync, toGoogleCalendarLinkSummary } from "@/lib/google-calendar/sync";

const noStore = { "Cache-Control": "no-store" };

function configured(env: CloudflareEnv): boolean {
	return !!(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
}

/** The signed-in user's Google Calendar link: each person manages only their own. */
export async function GET(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	const link = await getGoogleCalendarLink(env, auth.user.id);
	return NextResponse.json({ configured: configured(env), link: link ? toGoogleCalendarLinkSummary(link) : null }, { headers: noStore });
}

/** `{ "action": "sync" }`: sync now, or turn a disabled link back on. */
export async function POST(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const body = (await request.json().catch(() => ({}))) as { action?: unknown };
	if (body.action !== "sync") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
	if (!configured(env)) return NextResponse.json({ error: "GOOGLE_SERVICE_ACCOUNT_JSON is not configured on this server" }, { status: 400 });
	const link = await startGoogleCalendarSync(env, auth.user.id);
	if (!link) return NextResponse.json({ error: "Link a personal mailbox to a Google Workspace account first" }, { status: 404 });
	return NextResponse.json({ configured: true, link: toGoogleCalendarLinkSummary(link) }, { headers: noStore });
}

/** Stops the sync. Events already copied stay; the link is not recreated automatically. */
export async function DELETE(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return auth.error;
	if (!hasValidSessionMutationOrigin(request)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
	const link = await disableGoogleCalendarLink(env, auth.user.id);
	if (!link) return NextResponse.json({ error: "No Google Calendar link" }, { status: 404 });
	return NextResponse.json({ configured: configured(env), link: toGoogleCalendarLinkSummary(link) }, { headers: noStore });
}
