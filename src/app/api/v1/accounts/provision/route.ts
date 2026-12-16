import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { mailboxes } from "@/db/schema";
import { createAccountResponse } from "@/app/api/accounts/create";
import { getServerTranslator } from "@/lib/i18n/server";
import { fail, provisionAccountSchema, provisioningAuth, publicOrigin, readJson } from "@/lib/provisioning/route-utils";
import { randomPassword, splitAddress } from "@/lib/provisioning/provisioning-utils";
import { ensureGoogleAccount, finishProvisionedAccount, linkProvisionedGmail, lookupAddress } from "@/lib/provisioning/service";
import { sendAccountSetupLink } from "@/lib/provisioning/setup-link";
import type { GmailLinkOutcome, ProvisionedGoogleAccount } from "@/lib/provisioning/provisioning-types";

const LOCAL_PART = /^[a-zA-Z0-9._%+-]+$/;

/**
 * Provisionamento idempotente de conta + caixa pessoal (admissão no Luwei Flow).
 * Mesmo endereço de novo responde 200 com o que já existe; nada é duplicado.
 */
export async function POST(request: Request) {
	const { env, auth, error } = await provisioningAuth(request, "accounts");
	if (error) return error;
	const parsed = provisionAccountSchema.safeParse(await readJson(request));
	if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
	const input = parsed.data;
	const { localPart, hostname } = splitAddress(input.address);
	if (!LOCAL_PART.test(localPart) || localPart.length > 64) return fail({ status: 400, error: "Invalid address username", code: "invalid_address" });

	const current = await lookupAddress(env, auth!.userId, input.address);
	if (!current.domain) return fail({ status: 404, error: `Domain ${hostname} is not registered for this key`, code: "domain_not_found" });
	if (current.domain.status !== "active") return fail({ status: 409, error: "The domain is not active", code: "domain_inactive" });
	if (current.domain.provisioningMode === "unavailable") {
		return fail({ status: 422, error: "The domain does not receive mail here and Google Workspace is not configured", code: "domain_unavailable" });
	}
	if (current.mailbox) {
		if (current.account && current.account.email === input.address) {
			return NextResponse.json({ status: "existing", mode: current.domain.provisioningMode, account: current.account, mailbox: current.mailbox });
		}
		return fail({ status: 409, error: "The address already belongs to another mailbox or alias", code: "address_taken" });
	}
	if ("unmanaged" in current && current.unmanaged) return fail({ status: 409, error: "The address belongs to an account this key does not manage", code: "address_taken" });

	let google: ProvisionedGoogleAccount = { status: "skipped" };
	if (current.domain.provisioningMode === "google_workspace") {
		const ensured = await ensureGoogleAccount(env, { address: input.address, name: input.name, recoveryEmail: input.resetEmail ?? null, createIfMissing: input.google.createIfMissing });
		if (!ensured.ok) return fail(ensured);
		google = ensured.google;
	}

	const created = await createAccountResponse(env, auth!.user, {
		username: localPart,
		domainId: current.domain.id,
		password: randomPassword(32),
		role: "user",
		useAllDomains: true,
		aliases: [],
	});
	if (created.status !== 201) {
		const body = (await created.json().catch(() => ({}))) as { error?: unknown };
		// A conta Google criada agora continua lá: o Flow tenta de novo e ela será "existing".
		return NextResponse.json({ error: body.error ?? "Account creation failed", code: "account_create_failed", google: { status: google.status } }, { status: created.status });
	}
	const { account } = (await created.json()) as { account: { id: string; email: string } };
	await finishProvisionedAccount(env, { userId: account.id, mailboxAddress: input.address, hostname, name: input.name, resetEmail: input.resetEmail ?? null });
	const [mailbox] = await getDb(env)
		.select({ id: mailboxes.id })
		.from(mailboxes)
		.where(and(eq(mailboxes.userId, account.id), eq(mailboxes.domainId, current.domain.id), eq(mailboxes.localPart, localPart)))
		.limit(1);

	let gmail: GmailLinkOutcome = { status: "not_applicable" };
	if (current.domain.provisioningMode === "google_workspace" && mailbox) gmail = await linkProvisionedGmail(env, mailbox.id, input.address, auth!.userId);

	let setupLink: { status: "sent" | "skipped" | "failed"; sentTo?: string; expiresAt?: Date; error?: string } = { status: "skipped" };
	if (input.sendSetupLink && input.resetEmail) {
		const sent = await sendAccountSetupLink(env, account.id, publicOrigin(env, request), await getServerTranslator());
		setupLink = sent.ok ? { status: "sent", sentTo: sent.sentTo, expiresAt: sent.expiresAt } : { status: "failed", error: sent.error };
	}

	return NextResponse.json({
		status: "created",
		mode: current.domain.provisioningMode,
		account: { id: account.id, email: account.email, name: input.name },
		mailbox: mailbox ? { id: mailbox.id, address: input.address } : null,
		google,
		gmail,
		setupLink,
	}, { status: 201, headers: { "Cache-Control": "no-store" } });
}
