import { NextResponse } from "next/server";
import { getServerTranslator } from "@/lib/i18n/server";
import { fail, provisioningAuth, publicOrigin, reactivateAccountSchema, readJson } from "@/lib/provisioning/route-utils";
import { reactivateAccount } from "@/lib/provisioning/service";
import { sendAccountSetupLink } from "@/lib/provisioning/setup-link";
import type { AdminAccountRouteParams } from "../types";

/** Reativa a conta suspensa pelo provisionamento e devolve as caixas que viraram compartilhadas. */
export async function POST(request: Request, { params }: AdminAccountRouteParams) {
	const { env, auth, error } = await provisioningAuth(request, "accounts");
	if (error) return error;
	const parsed = reactivateAccountSchema.safeParse(await readJson(request));
	if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	const { id } = await params;
	const result = await reactivateAccount(env, auth!.userId, id, { google: parsed.data.google });
	if (!result.ok) return fail(result);
	let setupLink: { status: "sent" | "skipped" | "failed"; error?: string } = { status: "skipped" };
	if (parsed.data.sendSetupLink) {
		const sent = await sendAccountSetupLink(env, id, publicOrigin(env, request), await getServerTranslator());
		setupLink = sent.ok ? { status: "sent" } : { status: "failed", error: sent.error };
	}
	return NextResponse.json({ ok: true, mailboxIds: result.mailboxIds, google: result.google, setupLink }, { headers: { "Cache-Control": "no-store" } });
}
