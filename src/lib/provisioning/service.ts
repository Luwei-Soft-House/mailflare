import { and, eq, inArray, or } from "drizzle-orm";
import { getDb } from "@/db";
import { auditLogs, domains, gmailLinks, mailboxAccess, mailboxAliases, mailboxes, users } from "@/db/schema";
import { automaticMailboxSignature } from "@/lib/branding/signature-templates";
import { deleteUserSessions } from "@/lib/auth/session";
import { getAccountSeatError } from "@/lib/licenses/seats";
import { createAuditLog } from "@/lib/mailboxes/audit";
import { newId } from "@/lib/ids";
import { GmailClient } from "@/lib/gmail/api";
import { isGmailConfigured, linkMailboxToGmail } from "@/lib/gmail/links";
import { GoogleDirectoryClient } from "./google-directory";
import {
	domainProvisioningMode,
	mailboxIdsFromSuspensionMetadata,
	randomPassword,
	splitAddress,
	splitPersonName,
} from "./provisioning-utils";
import type { DomainProvisioningMode, GmailLinkOutcome, GoogleOffboardingAction, ProvisionedGoogleAccount } from "./provisioning-types";

type Db = ReturnType<typeof getDb>;
type Fail = { ok: false; status: number; error: string; code: string };

export const SUSPENDED_ACTION = "account.provisioning_suspended";
export const REACTIVATED_ACTION = "account.provisioning_reactivated";

/** Contas que esta chave de admin administra: ela mesma e as que ela criou (isolamento do v1). */
function managedBy(adminUserId: string) {
	return or(eq(users.id, adminUserId), eq(users.createdByUserId, adminUserId));
}

export function provisioningModeFor(env: CloudflareEnv, domain: { receivingProvider: string | null }): DomainProvisioningMode {
	return domainProvisioningMode(domain, isGmailConfigured(env));
}

/** Situação de um endereço: caixa, dono, domínio, modo de provisionamento e espelho do Gmail. */
export async function lookupAddress(env: CloudflareEnv, adminUserId: string, address: string) {
	const db = getDb(env);
	const { localPart, hostname } = splitAddress(address);
	const [domain] = await db.select().from(domains).where(and(eq(domains.hostname, hostname), eq(domains.userId, adminUserId))).limit(1);
	if (!domain) return { domain: null, mailbox: null };
	const domainView = {
		id: domain.id,
		hostname: domain.hostname,
		status: domain.status,
		receivingProvider: domain.receivingProvider,
		sendingProvider: domain.sendingProvider,
		provisioningMode: provisioningModeFor(env, domain),
	};
	let [row] = await db
		.select({ mailbox: mailboxes, owner: users })
		.from(mailboxes)
		.innerJoin(users, eq(mailboxes.userId, users.id))
		.where(and(eq(mailboxes.domainId, domain.id), eq(mailboxes.localPart, localPart)))
		.limit(1);
	let viaAlias = false;
	if (!row) {
		[row] = await db
			.select({ mailbox: mailboxes, owner: users })
			.from(mailboxAliases)
			.innerJoin(mailboxes, eq(mailboxAliases.mailboxId, mailboxes.id))
			.innerJoin(users, eq(mailboxes.userId, users.id))
			.where(and(eq(mailboxAliases.domainId, domain.id), eq(mailboxAliases.localPart, localPart)))
			.limit(1);
		viaAlias = !!row;
	}
	if (!row) return { domain: domainView, mailbox: null };
	const managed = row.owner.id === adminUserId || row.owner.createdByUserId === adminUserId;
	if (!managed) return { domain: domainView, mailbox: null, unmanaged: true };
	const [link] = await db.select().from(gmailLinks).where(eq(gmailLinks.mailboxId, row.mailbox.id)).limit(1);
	// Caixa do ex-colaborador vira compartilhada: o titular original fica na auditoria da suspensão.
	const account = await accountForAddress(db, adminUserId, address);
	return {
		domain: domainView,
		mailbox: {
			id: row.mailbox.id,
			address: `${row.mailbox.localPart}@${domain.hostname}`,
			matchedAlias: viaAlias,
			type: row.mailbox.type,
			disabled: row.mailbox.disabled,
			displayName: row.mailbox.displayName,
			ownerUserId: row.owner.id,
			createdAt: row.mailbox.createdAt,
			gmail: link ? { googleEmail: link.googleEmail, status: link.status, lastError: link.lastError, lastSyncAt: link.lastSyncAt } : null,
		},
		account,
	};
}

async function accountForAddress(db: Db, adminUserId: string, address: string) {
	const [account] = await db.select().from(users).where(and(eq(users.email, address), managedBy(adminUserId))).limit(1);
	if (!account) return null;
	return {
		id: account.id,
		email: account.email,
		name: account.name,
		disabled: account.disabled,
		deletedAt: account.deletedAt,
		resetEmail: account.resetEmail,
		mustChangePassword: account.mustChangePassword,
		lastSignInAt: account.lastSignInAt,
	};
}

/** Conta Google: confere se existe e, quando permitido e configurado, cria. */
export async function ensureGoogleAccount(
	env: CloudflareEnv,
	input: { address: string; name: string; recoveryEmail: string | null; createIfMissing: boolean },
): Promise<{ ok: true; google: ProvisionedGoogleAccount } | Fail> {
	const directory = GoogleDirectoryClient.fromEnv(env);
	if (directory) {
		try {
			const existing = await directory.getUser(input.address);
			if (existing) {
				if (existing.suspended) return { ok: false, status: 409, error: "The Google account is suspended", code: "google_account_suspended" };
				return { ok: true, google: { status: "existing" } };
			}
			if (!input.createIfMissing) return { ok: false, status: 422, error: "The Google Workspace account does not exist", code: "google_account_missing" };
			const temporaryPassword = randomPassword(16);
			await directory.createUser({ email: input.address, ...splitPersonName(input.name, splitAddress(input.address).localPart), password: temporaryPassword, recoveryEmail: input.recoveryEmail });
			return { ok: true, google: { status: "created", temporaryPassword } };
		} catch (error) {
			return { ok: false, status: 502, error: error instanceof Error ? error.message : "Google Directory failed", code: "google_directory_error" };
		}
	}
	// Sem Directory API: a prova de existência é o próprio Gmail aceitar a representação.
	try {
		await GmailClient.fromEnv(env, input.address).getProfile();
		return { ok: true, google: { status: "existing" } };
	} catch {
		return {
			ok: false,
			status: 422,
			error: "The Google Workspace account does not exist or the service account cannot read it. Create it in Google Admin or set GOOGLE_DIRECTORY_ADMIN_EMAIL.",
			code: "google_account_missing",
		};
	}
}

/** Completa a conta criada: nome real, e-mail de recuperação e assinatura com o nome. */
export async function finishProvisionedAccount(env: CloudflareEnv, input: { userId: string; mailboxAddress: string; hostname: string; name: string; resetEmail: string | null }) {
	const db = getDb(env);
	const { localPart } = splitAddress(input.mailboxAddress);
	await db.update(users).set({ name: input.name, resetEmail: input.resetEmail }).where(eq(users.id, input.userId));
	await db
		.update(mailboxes)
		.set({ displayName: input.name, signature: automaticMailboxSignature(input.hostname, { localPart, displayName: input.name }) })
		.where(and(eq(mailboxes.userId, input.userId), eq(mailboxes.localPart, localPart)));
}

export async function linkProvisionedGmail(env: CloudflareEnv, mailboxId: string, address: string, actorUserId: string): Promise<GmailLinkOutcome> {
	const result = await linkMailboxToGmail(env, { mailboxId, googleEmail: address, actorUserId });
	// Conta Google recém-criada pode levar minutos para o Gmail responder: o Flow tenta de novo depois.
	return result.ok ? { status: "linked" } : { status: "pending", error: result.error };
}

async function managedTarget(db: Db, adminUserId: string, userId: string) {
	const [account] = await db.select().from(users).where(and(eq(users.id, userId), eq(users.createdByUserId, adminUserId))).limit(1);
	return account ?? null;
}

async function resolveDelegates(db: Db, adminUserId: string, delegates: { userId?: string; email?: string }[], excludeId: string) {
	const ids = delegates.map((item) => item.userId).filter((id): id is string => !!id);
	const emails = delegates.map((item) => item.email?.trim().toLowerCase()).filter((email): email is string => !!email);
	if (!ids.length && !emails.length) return { found: [] as { id: string; email: string }[], missing: [] as string[] };
	const conditions = [...(ids.length ? [inArray(users.id, ids)] : []), ...(emails.length ? [inArray(users.email, emails)] : [])];
	const rows = await db
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(and(or(...conditions), managedBy(adminUserId), eq(users.disabled, false)));
	const found = rows.filter((row) => row.id !== excludeId);
	const missing = [...ids.filter((id) => !rows.some((row) => row.id === id)), ...emails.filter((email) => !rows.some((row) => row.email === email))];
	return { found, missing };
}

export type SuspendInput = {
	delegates: { userId?: string; email?: string }[];
	permission: "read_only" | "send_as" | "send_on_behalf" | "full_access";
	google: GoogleOffboardingAction;
};

/**
 * Desligamento: bloqueia o login e encerra as sessões; as caixas pessoais viram caixas
 * compartilhadas da conta de integração e ficam com quem foi indicado (gestor, T.I.), então o
 * e-mail que continuar chegando não se perde. Nada é apagado: reativar desfaz.
 */
export async function suspendAccount(env: CloudflareEnv, adminUserId: string, userId: string, input: SuspendInput) {
	const db = getDb(env);
	const account = await managedTarget(db, adminUserId, userId);
	if (!account) return { ok: false as const, status: 404, error: "Account not found", code: "not_found" };
	if (account.isPrimaryAdmin || account.role === "admin") return { ok: false as const, status: 403, error: "Admin accounts are not suspended by provisioning", code: "admin_protected" };
	const delegates = await resolveDelegates(db, adminUserId, input.delegates, userId);
	if (delegates.missing.length) return { ok: false as const, status: 404, error: `Delegate account not found or disabled: ${delegates.missing.join(", ")}`, code: "delegate_not_found" };

	const personal = await db
		.select({ id: mailboxes.id, localPart: mailboxes.localPart, hostname: domains.hostname, receivingProvider: domains.receivingProvider })
		.from(mailboxes)
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.where(and(eq(mailboxes.userId, userId), eq(mailboxes.type, "personal")));
	const mailboxIds = personal.map((mailbox) => mailbox.id);

	await db.update(users).set({ disabled: true }).where(eq(users.id, userId));
	await deleteUserSessions(env, userId);
	if (mailboxIds.length) {
		await db.update(mailboxes).set({ type: "shared", userId: adminUserId }).where(inArray(mailboxes.id, mailboxIds));
		for (const mailboxId of mailboxIds) {
			for (const delegate of delegates.found) {
				await db
					.insert(mailboxAccess)
					.values({ id: newId("mac"), mailboxId, userId: delegate.id, permission: input.permission, createdByUserId: adminUserId })
					.onConflictDoUpdate({ target: [mailboxAccess.mailboxId, mailboxAccess.userId], set: { permission: input.permission, createdByUserId: adminUserId } });
			}
		}
	}

	const google = await applyGoogleOffboarding(env, account.email, personal, input.google);
	await createAuditLog(env, {
		actorUserId: adminUserId,
		targetUserId: userId,
		action: SUSPENDED_ACTION,
		metadata: { mailboxIds, delegateUserIds: delegates.found.map((item) => item.id), permission: input.permission, google },
	});
	return { ok: true as const, mailboxIds, delegates: delegates.found, google };
}

async function applyGoogleOffboarding(
	env: CloudflareEnv,
	email: string,
	personal: { hostname: string; receivingProvider: string | null }[],
	action: GoogleOffboardingAction,
): Promise<{ action: GoogleOffboardingAction; status: "done" | "skipped" | "failed"; error?: string }> {
	if (action === "none") return { action, status: "skipped" };
	const isGoogle = personal.some((mailbox) => provisioningModeFor(env, mailbox) === "google_workspace" && email.endsWith(`@${mailbox.hostname}`));
	const directory = GoogleDirectoryClient.fromEnv(env);
	if (!isGoogle || !directory) return { action, status: "skipped", ...(isGoogle ? { error: "GOOGLE_DIRECTORY_ADMIN_EMAIL is not configured" } : {}) };
	try {
		if (action === "suspend") {
			await directory.setSuspended(email, true);
		} else {
			// Troca a senha e derruba as sessões; a conta segue recebendo e o espelho continua.
			await directory.resetPassword(email, randomPassword(24));
			await directory.signOut(email).catch((error) => console.warn("Google signOut failed", error));
		}
		return { action, status: "done" };
	} catch (error) {
		return { action, status: "failed", error: error instanceof Error ? error.message : "Google Directory failed" };
	}
}

/** Reativação (readmissão, desligamento cancelado): devolve as caixas da última suspensão. */
export async function reactivateAccount(env: CloudflareEnv, adminUserId: string, userId: string, input: { google: boolean }) {
	const db = getDb(env);
	const account = await managedTarget(db, adminUserId, userId);
	if (!account) return { ok: false as const, status: 404, error: "Account not found", code: "not_found" };
	if (account.deletedAt) return { ok: false as const, status: 409, error: "Restore the deleted account first", code: "account_deleted" };
	if (account.disabled) {
		const seatError = await getAccountSeatError(env);
		if (seatError) return { ok: false as const, status: 403, error: seatError, code: "seat_limit" };
	}
	// Une as caixas de todas as suspensões desta conta. A ordem da auditoria não é confiável
	// (precisão de segundos); quem decide é o estado atual, filtrado logo abaixo: só volta o que
	// ainda está compartilhado e é da conta de integração. Caixa já devolvida segue pessoal.
	const history = await db
		.select({ metadata: auditLogs.metadata })
		.from(auditLogs)
		.where(and(eq(auditLogs.targetUserId, userId), eq(auditLogs.action, SUSPENDED_ACTION)));
	const candidateIds = new Set<string>();
	for (const entry of history) for (const id of mailboxIdsFromSuspensionMetadata(entry.metadata)) candidateIds.add(id);
	// Só volta o que ainda é da conta de integração e compartilhado (não mexe em caixa reatribuída).
	const restorable = candidateIds.size
		? await db
			.select({ id: mailboxes.id })
			.from(mailboxes)
			.where(and(inArray(mailboxes.id, [...candidateIds]), eq(mailboxes.userId, adminUserId), eq(mailboxes.type, "shared")))
		: [];
	const mailboxIds = restorable.map((row) => row.id);
	if (mailboxIds.length) {
		await db.delete(mailboxAccess).where(inArray(mailboxAccess.mailboxId, mailboxIds));
		await db.update(mailboxes).set({ type: "personal", userId }).where(inArray(mailboxes.id, mailboxIds));
	}
	await db.update(users).set({ disabled: false, mustChangePassword: true }).where(eq(users.id, userId));

	let google: { status: "done" | "skipped" | "failed"; temporaryPassword?: string; error?: string } = { status: "skipped" };
	const directory = input.google ? GoogleDirectoryClient.fromEnv(env) : null;
	if (directory) {
		try {
			const user = await directory.getUser(account.email);
			if (user) {
				if (user.suspended) await directory.setSuspended(account.email, false);
				const temporaryPassword = randomPassword(16);
				await directory.resetPassword(account.email, temporaryPassword);
				google = { status: "done", temporaryPassword };
			}
		} catch (error) {
			google = { status: "failed", error: error instanceof Error ? error.message : "Google Directory failed" };
		}
	}
	await createAuditLog(env, {
		actorUserId: adminUserId,
		targetUserId: userId,
		action: REACTIVATED_ACTION,
		metadata: { mailboxIds, google: google.status },
	});
	return { ok: true as const, mailboxIds, google };
}

/** Caixa compartilhada administrada pela chave (dona = conta de integração). */
export async function managedSharedMailbox(db: Db, adminUserId: string, mailboxId: string) {
	const [mailbox] = await db
		.select({ id: mailboxes.id, type: mailboxes.type })
		.from(mailboxes)
		.where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.userId, adminUserId)))
		.limit(1);
	return mailbox ?? null;
}

export async function listMailboxAccess(db: Db, mailboxId: string) {
	return db
		.select({ userId: mailboxAccess.userId, email: users.email, name: users.name, disabled: users.disabled, permission: mailboxAccess.permission, createdAt: mailboxAccess.createdAt })
		.from(mailboxAccess)
		.innerJoin(users, eq(mailboxAccess.userId, users.id))
		.where(eq(mailboxAccess.mailboxId, mailboxId));
}

export async function grantMailboxAccess(
	db: Db,
	adminUserId: string,
	mailboxId: string,
	input: { userId?: string; email?: string; permission: SuspendInput["permission"] },
) {
	const { found, missing } = await resolveDelegates(db, adminUserId, [{ userId: input.userId, email: input.email }], "");
	if (missing.length || !found.length) return { ok: false as const, status: 404, error: "Account not found or disabled", code: "account_not_found" };
	const grantee = found[0];
	if (grantee.id === adminUserId) return { ok: false as const, status: 400, error: "The integration account already owns this mailbox", code: "owner" };
	await db
		.insert(mailboxAccess)
		.values({ id: newId("mac"), mailboxId, userId: grantee.id, permission: input.permission, createdByUserId: adminUserId })
		.onConflictDoUpdate({ target: [mailboxAccess.mailboxId, mailboxAccess.userId], set: { permission: input.permission, createdByUserId: adminUserId } });
	return { ok: true as const, userId: grantee.id, email: grantee.email };
}
