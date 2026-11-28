import { gmailLinkDelete, gmailLinkGet, gmailLinkPost } from "@/lib/gmail/route-handlers";
import { managedMailbox } from "../utils";
import type { AdminMailboxRouteParams } from "../types";

/** Admin API twin of /api/mailboxes/[id]/gmail: an admin key with the `mailboxes` scope links a mailbox to Google Workspace. */
export async function GET(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await managedMailbox(request, (await params).id);
	if (access.error) return access.error;
	return gmailLinkGet(access.env, access.mailbox.id);
}

/** `{ "action": "link", "googleEmail": "..." }` or `{ "action": "sync" }`. */
export async function POST(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await managedMailbox(request, (await params).id);
	if (access.error) return access.error;
	return gmailLinkPost(access.env, request, access.mailbox.id, access.actorUserId);
}

export async function DELETE(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await managedMailbox(request, (await params).id);
	if (access.error) return access.error;
	return gmailLinkDelete(access.env, access.mailbox.id);
}
