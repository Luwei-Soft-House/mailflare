import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { mailboxAccess } from "@/db/schema";
import { canShareAdminMailboxes } from "@/lib/api/admin-auth";
import { fail, grantAccessSchema, provisioningAuth, readJson } from "@/lib/provisioning/route-utils";
import { grantMailboxAccess, listMailboxAccess, managedSharedMailbox } from "@/lib/provisioning/service";
import type { AdminMailboxRouteParams } from "../types";

/** Acesso de contas a uma caixa compartilhada da conta de integração (criada pelo v1 ou herdada de um desligamento). */
async function sharedMailbox(request: Request, id: string) {
	const access = await provisioningAuth(request, "mailboxes");
	if (access.error) return { ...access, mailbox: null };
	if (!(await canShareAdminMailboxes(access.env))) {
		return { ...access, mailbox: null, error: NextResponse.json({ error: "A Team license is required to share mailboxes" }, { status: 403 }) };
	}
	const mailbox = await managedSharedMailbox(getDb(access.env), access.auth!.userId, id);
	if (!mailbox) return { ...access, mailbox: null, error: fail({ status: 404, error: "Mailbox not found", code: "not_found" }) };
	if (mailbox.type !== "shared") {
		return { ...access, mailbox: null, error: fail({ status: 409, error: "Only shared mailboxes can be delegated", code: "not_shared" }) };
	}
	return { ...access, mailbox };
}

export async function GET(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await sharedMailbox(request, (await params).id);
	if (access.error) return access.error;
	return NextResponse.json({ members: await listMailboxAccess(getDb(access.env), access.mailbox!.id) });
}

export async function POST(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await sharedMailbox(request, (await params).id);
	if (access.error) return access.error;
	const parsed = grantAccessSchema.safeParse(await readJson(request));
	if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	const result = await grantMailboxAccess(getDb(access.env), access.auth!.userId, access.mailbox!.id, parsed.data);
	if (!result.ok) return fail(result);
	return NextResponse.json({ ok: true, userId: result.userId, email: result.email, permission: parsed.data.permission });
}

/** `DELETE ?userId=` revoga o acesso daquela conta. */
export async function DELETE(request: Request, { params }: AdminMailboxRouteParams) {
	const access = await sharedMailbox(request, (await params).id);
	if (access.error) return access.error;
	const userId = new URL(request.url).searchParams.get("userId");
	if (!userId) return fail({ status: 400, error: "userId is required", code: "invalid_request" });
	await getDb(access.env).delete(mailboxAccess).where(and(eq(mailboxAccess.mailboxId, access.mailbox!.id), eq(mailboxAccess.userId, userId)));
	return NextResponse.json({ ok: true });
}
