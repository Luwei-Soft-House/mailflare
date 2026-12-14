import { NextResponse } from "next/server";
import { eq, or } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import { isPrimaryAdmin } from "@/lib/auth/admin";
import { createUserAccountSchema } from "@/lib/validators";
import { accountListItemFromUser, getDomainForAdmin } from "@/app/api/accounts/utils";
import { createAccountResponse } from "@/app/api/accounts/create";
import { availableTestMailboxEmail, existingTestMailbox } from "@/app/api/accounts/test-mailboxes";
import { shortTestMailboxBase, testMailboxUserId, TEST_MAILBOX_DOMAIN } from "@/lib/accounts/test-expiration";

export async function GET(request: Request) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	if (!(await canManageAdminAccounts(env))) return NextResponse.json({ error: "A Pro or Team license is required to manage accounts" }, { status: 403 });
	const db = getDb(env);
	const query = new URL(request.url).searchParams;
	if (query.has("testMailboxCompanyId")) {
		const userId = testMailboxUserId(query.get("testMailboxCompanyId") ?? "");
		const username = query.get("username") ?? "";
		const domainId = query.get("domainId");
		const headers = { "Cache-Control": "private, no-store" };
		if (!userId || !domainId || shortTestMailboxBase(username) !== username) {
			return NextResponse.json({ error: "Empresa, nome ou domínio de teste inválido" }, { status: 400, headers });
		}
		const domain = await getDomainForAdmin(db, auth.user, domainId);
		if (!domain || domain.hostname !== TEST_MAILBOX_DOMAIN || domain.status !== "active") {
			return NextResponse.json({ error: "Domínio de teste indisponível" }, { status: 404, headers });
		}
		const existing = await existingTestMailbox(db, auth.userId, userId, new Date());
		if (existing.state === "unavailable") {
			return NextResponse.json({ error: "Caixa de teste indisponível para essa empresa" }, { status: 409, headers });
		}
		const email = existing.state === "existing" ? existing.email : await availableTestMailboxEmail(db, domain, username);
		return NextResponse.json({ testMailboxEmail: email }, { headers });
	}
	const rows = await db.select().from(users).where(or(eq(users.id, auth.userId), eq(users.createdByUserId, auth.userId)));
	return NextResponse.json({ accounts: rows.map(accountListItemFromUser), testMailboxRetentionDays: [30, 60, 90], testMailboxNaming: "short-v1" });
}

export async function POST(request: Request) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "accounts");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	if (!(await canManageAdminAccounts(env))) return NextResponse.json({ error: "A Pro or Team license is required to manage accounts" }, { status: 403 });
	const parsed = createUserAccountSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	if (parsed.data.role === "admin" && !isPrimaryAdmin(auth.user)) {
		return NextResponse.json({ error: "Only the primary admin can create admin accounts" }, { status: 403 });
	}
	return createAccountResponse(env, auth.user, parsed.data);
}
