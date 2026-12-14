import { and, eq, isNotNull, like, or } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { domains, mailboxAliases, mailboxes, users } from "@/db/schema";
import { isTestMailboxAddress, legacyTestMailboxUserId, TEST_MAILBOX_DOMAIN } from "@/lib/accounts/test-expiration";
import { normalizeRecipientLocalPart } from "@/lib/email/recipient-address";

const testAccount = {
	id: users.id, email: users.email, role: users.role, isPrimaryAdmin: users.isPrimaryAdmin,
	createdByUserId: users.createdByUserId, disabled: users.disabled, deletedAt: users.deletedAt,
	testMailboxExpiresAt: users.testMailboxExpiresAt,
};

/** A stable ID belongs to exactly one company. Older accounts carry the same ID in the address. */
export async function existingTestMailbox(db: AppDatabase, actorId: string, userId: string, now: Date) {
	const [stable] = await db.select(testAccount).from(users).where(eq(users.id, userId)).limit(1);
	let account: typeof stable | undefined = stable;
	if (!account) {
		const legacySuffix = userId.slice("usr_lab_".length);
		const legacy = await db.select(testAccount).from(users).where(and(
			eq(users.role, "user"), eq(users.isPrimaryAdmin, false),
			like(users.email, `lab-%-${legacySuffix}@${TEST_MAILBOX_DOMAIN}`), isNotNull(users.testMailboxExpiresAt),
		)).orderBy(users.createdAt, users.id);
		const matching = legacy.filter((row) => legacyTestMailboxUserId(row.email) === userId);
		account = matching.find((row) => row.createdByUserId === actorId) ?? matching[0];
	}
	if (!account) return { state: "available" } as const;
	const legacyId = legacyTestMailboxUserId(account.email);
	if (account.createdByUserId !== actorId || account.role !== "user" || account.isPrimaryAdmin ||
		account.disabled || account.deletedAt || !account.testMailboxExpiresAt || account.testMailboxExpiresAt <= now ||
		(legacyId && legacyId !== userId) || !isTestMailboxAddress(account.email, account.id)) {
		return { state: "unavailable" } as const;
	}
	return { state: "existing", email: account.email } as const;
}

export async function availableTestMailboxEmail(
	db: AppDatabase, domain: { id: string; userId: string }, base: string,
): Promise<string> {
	const [existingAccounts, existingMailboxes, existingAliases] = await Promise.all([
		db.select({ email: users.email }).from(users).where(like(users.email, `%@${TEST_MAILBOX_DOMAIN}`)),
		db.select({ localPart: mailboxes.localPart }).from(mailboxes)
			.innerJoin(domains, eq(domains.id, mailboxes.domainId))
			.where(or(eq(mailboxes.domainId, domain.id), and(eq(domains.userId, domain.userId), eq(mailboxes.useAllDomains, true)))),
		db.select({ localPart: mailboxAliases.localPart }).from(mailboxAliases).where(eq(mailboxAliases.domainId, domain.id)),
	]);
	const occupied = new Set(existingAccounts.map(({ email }) => normalizeRecipientLocalPart(email.split("@", 1)[0])));
	for (const { localPart } of [...existingMailboxes, ...existingAliases]) occupied.add(normalizeRecipientLocalPart(localPart));
	let candidate = base;
	for (let suffix = 2; occupied.has(candidate); suffix++) candidate = `${base}${suffix}`;
	return `${candidate}@${TEST_MAILBOX_DOMAIN}`;
}
