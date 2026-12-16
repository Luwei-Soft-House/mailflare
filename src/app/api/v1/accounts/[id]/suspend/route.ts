import { NextResponse } from "next/server";
import { fail, provisioningAuth, readJson, suspendAccountSchema } from "@/lib/provisioning/route-utils";
import { suspendAccount } from "@/lib/provisioning/service";
import type { AdminAccountRouteParams } from "../types";

/**
 * Desligamento: bloqueia login e sessões; as caixas pessoais passam a compartilhadas com os
 * `delegates` (gestor, T.I.). `google`: `lock` troca a senha e encerra sessões no Google
 * (continua recebendo), `suspend` suspende a conta Google, `none` não mexe no Google.
 */
export async function POST(request: Request, { params }: AdminAccountRouteParams) {
	const { env, auth, error } = await provisioningAuth(request, "accounts");
	if (error) return error;
	const parsed = suspendAccountSchema.safeParse(await readJson(request));
	if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	const { id } = await params;
	const result = await suspendAccount(env, auth!.userId, id, parsed.data);
	if (!result.ok) return fail(result);
	return NextResponse.json({ ok: true, mailboxIds: result.mailboxIds, delegates: result.delegates, google: result.google });
}
