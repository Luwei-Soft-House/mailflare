import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { passwordResetTokens, users } from "@/db/schema";
import { newId } from "@/lib/ids";
import { hasPasswordHash } from "@/lib/auth/password";
import { hashSessionToken } from "@/lib/auth/session";
import { getBranding } from "@/lib/branding/service";
import { sendSystemEmail } from "@/lib/email/system-mail";
import { escapeHtml } from "@/lib/auth/password-reset-utils";
import type { Translator } from "@/lib/i18n/utils";
import { SETUP_LINK_HOURS } from "./provisioning-utils";

export type SetupLinkResult =
	| { ok: true; sentTo: string; expiresAt: Date }
	| { ok: false; status: number; error: string; code: string };

export function buildAccountSetupEmail(
	t: Translator,
	{ email, appName, link, hours }: { email: string; appName: string; link: string; hours: number },
): { subject: string; text: string; html: string } {
	const ignore = t("auth.setupMail.ignore");
	return {
		subject: t("auth.setupMail.subject", { appName }),
		text: [t("auth.setupMail.intro", { email, appName }), "", t("auth.setupMail.instructions", { hours }), link, "", ignore].join("\n"),
		html: `<p>${t("auth.setupMail.intro", { email: `<b>${escapeHtml(email)}</b>`, appName: escapeHtml(appName) })}</p><p>${escapeHtml(t("auth.setupMail.instructions", { hours }))}</p><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>${escapeHtml(ignore)}</p>`,
	};
}

/**
 * Link de primeiro acesso (definir senha) enviado ao e-mail de recuperação da conta, em geral o
 * e-mail pessoal informado pelo RH. Usa o mesmo token e a mesma página da redefinição de senha,
 * com validade maior; a senha nunca passa pela API.
 */
export async function sendAccountSetupLink(env: CloudflareEnv, userId: string, origin: string, t: Translator): Promise<SetupLinkResult> {
	const db = getDb(env);
	const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
	if (!user) return { ok: false, status: 404, error: "Account not found", code: "not_found" };
	if (user.disabled) return { ok: false, status: 409, error: "The account is suspended", code: "account_disabled" };
	if (!user.resetEmail) return { ok: false, status: 409, error: "The account has no recovery email", code: "no_recovery_email" };
	if (!hasPasswordHash(user.passwordHash)) return { ok: false, status: 409, error: "The account uses passkeys only", code: "passkey_only" };

	const token = newId("prt");
	const expiresAt = new Date(Date.now() + SETUP_LINK_HOURS * 60 * 60 * 1000);
	await db.insert(passwordResetTokens).values({ id: newId(), userId: user.id, tokenHash: await hashSessionToken(token), expiresAt });
	const link = `${origin}/reset-password?token=${encodeURIComponent(token)}`;
	const { appName } = await getBranding(env);
	const sent = await sendSystemEmail(env, { to: user.resetEmail, ...buildAccountSetupEmail(t, { email: user.email, appName, link, hours: SETUP_LINK_HOURS }) });
	if (!sent) return { ok: false, status: 503, error: "No domain can send system mail; the link was not delivered", code: "mail_not_sent" };
	return { ok: true, sentTo: user.resetEmail, expiresAt };
}
