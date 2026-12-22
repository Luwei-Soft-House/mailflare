import { and, eq, notExists } from "drizzle-orm";
import { getDb } from "@/db";
import { domains, gmailLinks, mailboxAliases, mailboxes, users } from "@/db/schema";
import { MANUAL_ZONE_ID } from "@/lib/domains/provision";
import { newId } from "@/lib/ids";
import { EXTERNAL_ACCOUNT_ROUTING_STATUS } from "@/lib/mailboxes/domain-addresses-utils";
import { GmailClient } from "./api";
import type { GmailLinkSummary } from "./gmail-types";
import { getGmailLink, linkMailboxToGmail, requestGmailSync, toGmailLinkSummary, unlinkMailboxFromGmail } from "./links";
import { isGoogleOAuthLink, listGoogleOAuthLinkIds } from "./oauth";
import { type GoogleOAuthTokens, hasGmailScope, splitGoogleAddress } from "./oauth-utils";

/**
 * `taken`: a conta ou o endereço já é de outra pessoa; `hosted`: o endereço é de um domínio que
 * o Luwei Mail recebe (caixa corporativa, criada pelo administrador); `scope`: a pessoa não
 * concedeu o acesso ao Gmail; `google`: o Google recusou ou não respondeu.
 */
export type ConnectGoogleAccountResult =
	| { ok: true; link: GmailLinkSummary }
	| { ok: false; reason: "taken" | "hosted" | "scope" | "google" };

export type GoogleAccountSummary = GmailLinkSummary & { address: string; selfService: boolean };

/**
 * Conecta a conta Google que a pessoa acabou de autorizar. A conta vira uma caixa própria dela,
 * com o endereço do Google: nada se mistura com a caixa corporativa. O domínio de um endereço
 * externo (gmail.com, por exemplo) entra como domínio pendente, sem DNS, sem envio e sem
 * recebimento — a caixa só existe como espelho da conta, lida e enviada pela API do Gmail.
 */
export async function connectGoogleAccount(env: CloudflareEnv, user: { id: string; name?: string | null }, tokens: GoogleOAuthTokens): Promise<ConnectGoogleAccountResult> {
	// Escopo vazio = resposta antiga do Google sem a lista; a chamada ao perfil decide.
	if (tokens.scope && !hasGmailScope(tokens.scope)) return { ok: false, reason: "scope" };
	let googleEmail: string;
	try {
		const profile = await GmailClient.withToken(async () => tokens.accessToken, "me").getProfile();
		googleEmail = profile.emailAddress.trim().toLowerCase();
	} catch (error) {
		console.warn("Conta Google: perfil recusado", error instanceof Error ? error.message : "erro");
		return { ok: false, reason: "google" };
	}
	const address = splitGoogleAddress(googleEmail);
	if (!address) return { ok: false, reason: "google" };

	const db = getDb(env);
	let mailboxId: string | null = null;
	let created: { mailboxId: string; domainId: string | null } | null = null;

	const [linked] = await db
		.select({ mailboxId: gmailLinks.mailboxId, ownerUserId: mailboxes.userId })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.where(eq(gmailLinks.googleEmail, googleEmail))
		.limit(1);
	if (linked) {
		// Reconectar a própria conta troca a credencial; a de outra pessoa nunca.
		if (linked.ownerUserId !== user.id) return { ok: false, reason: "taken" };
		mailboxId = linked.mailboxId;
	} else {
		const [domain] = await db.select().from(domains).where(eq(domains.hostname, address.hostname)).limit(1);
		if (domain) {
			const [mailbox] = await db.select().from(mailboxes).where(and(eq(mailboxes.domainId, domain.id), eq(mailboxes.localPart, address.localPart))).limit(1);
			// Num domínio que o Luwei Mail recebe, a caixa é corporativa: só o administrador cria ou vincula.
			if (domain.receivingProvider !== "none") return { ok: false, reason: mailbox && mailbox.userId !== user.id ? "taken" : "hosted" };
			if (mailbox) {
				if (mailbox.userId !== user.id || mailbox.type !== "personal") return { ok: false, reason: "taken" };
				if (await getGmailLink(env, mailbox.id)) return { ok: false, reason: "taken" };
				mailboxId = mailbox.id;
			} else {
				const [alias] = await db.select({ id: mailboxAliases.id }).from(mailboxAliases).where(and(eq(mailboxAliases.domainId, domain.id), eq(mailboxAliases.localPart, address.localPart))).limit(1);
				if (alias) return { ok: false, reason: "taken" };
			}
		}
		if (!mailboxId) {
			let domainId = domain?.id ?? null;
			let createdDomainId: string | null = null;
			if (!domainId) {
				const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.isPrimaryAdmin, true)).limit(1);
				domainId = createdDomainId = newId("dom");
				await db
					.insert(domains)
					.values({
						id: domainId,
						userId: owner?.id ?? user.id,
						hostname: address.hostname,
						zoneId: MANUAL_ZONE_ID,
						// Nunca "active": assim o domínio fica fora dos endereços de "todos os domínios" das
						// caixas corporativas e da resolução de e-mail recebido.
						status: "pending",
						routingStatus: EXTERNAL_ACCOUNT_ROUTING_STATUS,
						sendingProvider: "none",
						receivingProvider: "none",
						dnsSkipped: true,
					})
					.onConflictDoNothing();
				// Outra conexão simultânea pode ter criado o mesmo domínio.
				const [current] = await db.select({ id: domains.id }).from(domains).where(eq(domains.hostname, address.hostname)).limit(1);
				if (!current) return { ok: false, reason: "google" };
				if (current.id !== domainId) {
					domainId = current.id;
					createdDomainId = null;
				}
			}
			mailboxId = newId("mbx");
			try {
				await db.insert(mailboxes).values({ id: mailboxId, userId: user.id, domainId, localPart: address.localPart, displayName: user.name ?? null, type: "personal", useAllDomains: false });
			} catch {
				if (createdDomainId) await removeUnusedExternalDomain(db, createdDomainId);
				return { ok: false, reason: "taken" };
			}
			created = { mailboxId, domainId: createdDomainId };
		}
	}

	const result = await linkMailboxToGmail(env, { mailboxId, googleEmail, actorUserId: user.id, oauth: tokens });
	if (result.ok) return { ok: true, link: result.link };
	if (created) {
		await db.delete(mailboxes).where(eq(mailboxes.id, created.mailboxId));
		if (created.domainId) await removeUnusedExternalDomain(db, created.domainId);
	}
	return { ok: false, reason: result.status === 409 ? "taken" : "google" };
}

/**
 * Desfaz o domínio criado por uma conexão que falhou, mas só se nenhuma caixa o usa: outra
 * conexão simultânea pode ter aproveitado o mesmo domínio, e apagá-lo levaria a caixa dela junto.
 */
async function removeUnusedExternalDomain(db: ReturnType<typeof getDb>, domainId: string): Promise<void> {
	await db
		.delete(domains)
		.where(and(eq(domains.id, domainId), notExists(db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.domainId, domainId)))));
}

/** As contas Google ligadas às caixas da pessoa. `selfService`: conectada por ela, pelo login do Google. */
export async function listGoogleAccounts(env: CloudflareEnv, userId: string): Promise<GoogleAccountSummary[]> {
	const rows = await getDb(env)
		.select({ link: gmailLinks, localPart: mailboxes.localPart, hostname: domains.hostname })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.innerJoin(domains, eq(mailboxes.domainId, domains.id))
		.where(eq(mailboxes.userId, userId))
		.orderBy(gmailLinks.createdAt);
	if (!rows.length) return [];
	const oauthLinks = await listGoogleOAuthLinkIds(env);
	return rows.map((row) => ({ ...toGmailLinkSummary(row.link), address: `${row.localPart}@${row.hostname}`, selfService: oauthLinks.has(row.link.id) }));
}

/** O vínculo, só quando é de uma caixa da pessoa e foi conectado por ela (OAuth). */
async function ownSelfServiceLink(env: CloudflareEnv, userId: string, linkId: string): Promise<{ mailboxId: string } | null> {
	const [row] = await getDb(env)
		.select({ mailboxId: gmailLinks.mailboxId })
		.from(gmailLinks)
		.innerJoin(mailboxes, eq(gmailLinks.mailboxId, mailboxes.id))
		.where(and(eq(gmailLinks.id, linkId), eq(mailboxes.userId, userId)))
		.limit(1);
	return row && (await isGoogleOAuthLink(env, linkId)) ? row : null;
}

export async function syncGoogleAccount(env: CloudflareEnv, userId: string, linkId: string): Promise<GmailLinkSummary | null> {
	const own = await ownSelfServiceLink(env, userId, linkId);
	return own ? (await requestGmailSync(env, own.mailboxId)).link : null;
}

/**
 * Para de sincronizar; a caixa e as mensagens já copiadas ficam. O acesso não é revogado no
 * Google: o cliente OAuth é o mesmo do Luwei Flow, e revogar derrubaria a conta lá também.
 */
export async function disconnectGoogleAccount(env: CloudflareEnv, userId: string, linkId: string): Promise<boolean> {
	const own = await ownSelfServiceLink(env, userId, linkId);
	return own ? unlinkMailboxFromGmail(env, own.mailboxId) : false;
}
