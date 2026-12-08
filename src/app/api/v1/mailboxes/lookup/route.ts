import { NextResponse } from "next/server";
import { fail, provisioningAuth } from "@/lib/provisioning/route-utils";
import { normalizeAddress } from "@/lib/provisioning/provisioning-utils";
import { lookupAddress } from "@/lib/provisioning/service";

/**
 * `GET /api/v1/mailboxes/lookup?address=pessoa@dominio`: a caixa, a conta titular, o domínio
 * (com o modo de provisionamento) e o espelho do Gmail. Usado pelo Flow para validar o vínculo
 * de quem já trabalha na empresa.
 */
export async function GET(request: Request) {
	const { env, auth, error } = await provisioningAuth(request, "mailboxes");
	if (error) return error;
	const address = normalizeAddress(new URL(request.url).searchParams.get("address"));
	if (!address) return fail({ status: 400, error: "Enter a valid address", code: "invalid_address" });
	const result = await lookupAddress(env, auth!.userId, address);
	if (!result.domain) return fail({ status: 404, error: "Domain not registered for this key", code: "domain_not_found" });
	if (!result.mailbox) {
		const unmanaged = "unmanaged" in result && !!result.unmanaged;
		return NextResponse.json({ exists: false, unmanaged, domain: result.domain }, { status: unmanaged ? 409 : 404 });
	}
	return NextResponse.json({ exists: true, domain: result.domain, mailbox: result.mailbox, account: result.account });
}
