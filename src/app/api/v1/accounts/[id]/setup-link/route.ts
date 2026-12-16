import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { getServerTranslator } from "@/lib/i18n/server";
import { fail, provisioningAuth, publicOrigin } from "@/lib/provisioning/route-utils";
import { sendAccountSetupLink } from "@/lib/provisioning/setup-link";
import type { AdminAccountRouteParams } from "../types";

/** Reenvia o link de primeiro acesso (definir senha) ao e-mail de recuperação da conta. */
export async function POST(request: Request, { params }: AdminAccountRouteParams) {
	const { env, auth, error } = await provisioningAuth(request, "accounts");
	if (error) return error;
	const { id } = await params;
	const [account] = await getDb(env).select({ id: users.id }).from(users).where(and(eq(users.id, id), eq(users.createdByUserId, auth!.userId))).limit(1);
	if (!account) return fail({ status: 404, error: "Account not found", code: "not_found" });
	const result = await sendAccountSetupLink(env, id, publicOrigin(env, request), await getServerTranslator());
	if (!result.ok) return fail(result);
	return NextResponse.json({ ok: true, sentTo: result.sentTo, expiresAt: result.expiresAt });
}
