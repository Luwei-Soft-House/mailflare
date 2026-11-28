import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { gmailLinkDelete, gmailLinkGet, gmailLinkPost } from "@/lib/gmail/route-handlers";
import { getMailboxSettingsAccess } from "@/lib/mailboxes/settings-access";
import type { MailboxRouteParams } from "../types";

/** Only administrators who can configure the mailbox may link it to Google Workspace. */
async function authorize(request: Request, params: MailboxRouteParams["params"], mutation: boolean) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return { env, error: auth.error } as const;
	if (mutation && !hasValidSessionMutationOrigin(request)) return { env, error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) } as const;
	const { id } = await params;
	const access = await getMailboxSettingsAccess(env, auth.user, id);
	if (auth.user.role !== "admin" || !access?.canManage) {
		return { env, error: NextResponse.json({ error: "Mailbox not found" }, { status: 404 }) } as const;
	}
	return { env, userId: auth.user.id, mailboxId: id, error: null } as const;
}

export async function GET(request: Request, { params }: MailboxRouteParams) {
	const auth = await authorize(request, params, false);
	if (auth.error) return auth.error;
	return gmailLinkGet(auth.env, auth.mailboxId);
}

export async function POST(request: Request, { params }: MailboxRouteParams) {
	const auth = await authorize(request, params, true);
	if (auth.error) return auth.error;
	return gmailLinkPost(auth.env, request, auth.mailboxId, auth.userId);
}

export async function DELETE(request: Request, { params }: MailboxRouteParams) {
	const auth = await authorize(request, params, true);
	if (auth.error) return auth.error;
	return gmailLinkDelete(auth.env, auth.mailboxId);
}
