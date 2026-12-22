import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { gmailLinks } from "@/db/schema";
import { isMissingTableError } from "@/lib/database-errors";
import { newId } from "@/lib/ids";
import { GmailClient } from "./api";
import { deleteGoogleOAuthToken, rememberGoogleAccessToken, saveGoogleOAuthToken } from "./oauth";
import type { GoogleOAuthTokens } from "./oauth-utils";
import type { GmailLinkSummary, GmailSyncCursor } from "./gmail-types";
import { claimGmailSync, enqueueGmailSync, newGmailSyncStep } from "./sync";
import { normalizeGoogleEmail, parseSyncCursor, restartCursor, serializeSyncCursor } from "./sync-utils";

type LinkRow = typeof gmailLinks.$inferSelect;

export type GmailLinkResult =
	| { ok: true; link: GmailLinkSummary }
	| { ok: false; status: 400 | 409 | 502; error: string };

export function toGmailLinkSummary(row: LinkRow): GmailLinkSummary {
	return {
		id: row.id,
		mailboxId: row.mailboxId,
		googleEmail: row.googleEmail,
		status: row.status,
		phase: parseSyncCursor(row.syncCursor)?.phase ?? "incremental",
		lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
		lastError: row.lastError,
		createdAt: row.createdAt.toISOString(),
	};
}

/** The link of a mailbox, or null (also before the migration that adds the table). */
export async function getGmailLink(env: CloudflareEnv, mailboxId: string): Promise<LinkRow | null> {
	try {
		const [row] = await getDb(env).select().from(gmailLinks).where(eq(gmailLinks.mailboxId, mailboxId)).limit(1);
		return row ?? null;
	} catch (error) {
		if (isMissingTableError(error)) return null;
		throw error;
	}
}

export function isGmailConfigured(env: CloudflareEnv): boolean {
	return !!(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
}

/**
 * Links a mailbox to a Google address: proves the access works with `users.getProfile`,
 * stores the link and queues the import of the last days of mail. Linking an address again
 * restarts its sync. With `oauth` the access is the person's own Google sign-in and its
 * refresh token is stored with the link; without it, the service account with delegation.
 */
export async function linkMailboxToGmail(
	env: CloudflareEnv,
	input: { mailboxId: string; googleEmail: unknown; actorUserId: string; oauth?: GoogleOAuthTokens },
): Promise<GmailLinkResult> {
	const googleEmail = normalizeGoogleEmail(input.googleEmail);
	if (!googleEmail) return { ok: false, status: 400, error: "Enter the Google Workspace address to link" };
	const db = getDb(env);
	const [taken] = await db
		.select({ id: gmailLinks.id })
		.from(gmailLinks)
		.where(and(eq(gmailLinks.googleEmail, googleEmail), ne(gmailLinks.mailboxId, input.mailboxId)))
		.limit(1);
	if (taken) return { ok: false, status: 409, error: "That Google account is already linked to another mailbox" };

	let profile: { emailAddress: string; historyId: string };
	try {
		const client = input.oauth ? GmailClient.withToken(async () => input.oauth!.accessToken, googleEmail) : GmailClient.fromEnv(env, googleEmail);
		profile = await client.getProfile();
	} catch (error) {
		return { ok: false, status: 502, error: error instanceof Error ? error.message : "Google rejected the request" };
	}
	if (profile.emailAddress.toLowerCase() !== googleEmail) {
		return { ok: false, status: 400, error: `Google answered for ${profile.emailAddress}; use the account's primary address` };
	}

	const now = new Date();
	const cursor: GmailSyncCursor = restartCursor(profile.historyId, now.getTime());
	// Relinking replaces the cursor, so a step still queued for the previous link is ignored.
	const step = newGmailSyncStep();
	const values = {
		googleEmail,
		status: "syncing" as const,
		historyId: null,
		syncCursor: serializeSyncCursor(cursor, { step }),
		lastError: null,
		updatedAt: now,
	};
	const existing = await getGmailLink(env, input.mailboxId);
	let row: LinkRow;
	if (existing) {
		[row] = await db.update(gmailLinks).set(values).where(eq(gmailLinks.id, existing.id)).returning();
	} else {
		[row] = await db
			.insert(gmailLinks)
			.values({ id: newId("gml"), mailboxId: input.mailboxId, createdByUserId: input.actorUserId, createdAt: now, ...values })
			.returning();
	}
	// The credential is in place before the first sync step can run.
	if (input.oauth) {
		await saveGoogleOAuthToken(env, row.id, input.oauth);
		rememberGoogleAccessToken(row.id, input.oauth.accessToken, input.oauth.expiresInSeconds);
	} else {
		await deleteGoogleOAuthToken(env, row.id);
	}
	await enqueueGmailSync(env, row.id, step);
	return { ok: true, link: toGmailLinkSummary(row) };
}

/** Stops syncing; messages already copied stay in the mailbox. */
export async function unlinkMailboxFromGmail(env: CloudflareEnv, mailboxId: string): Promise<boolean> {
	const removed = await getDb(env).delete(gmailLinks).where(eq(gmailLinks.mailboxId, mailboxId)).returning({ id: gmailLinks.id });
	return removed.length > 0;
}

/** "Sync now": queues a chunk unless one is already running. */
export async function requestGmailSync(env: CloudflareEnv, mailboxId: string): Promise<{ link: GmailLinkSummary | null; queued: boolean }> {
	const link = await getGmailLink(env, mailboxId);
	if (!link) return { link: null, queued: false };
	const step = await claimGmailSync(env, link.id);
	if (step) await enqueueGmailSync(env, link.id, step);
	const queued = step !== null;
	const fresh = await getGmailLink(env, mailboxId);
	return { link: fresh ? toGmailLinkSummary(fresh) : null, queued };
}
