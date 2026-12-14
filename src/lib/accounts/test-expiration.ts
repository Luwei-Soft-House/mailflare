export const TEST_MAILBOX_DOMAIN = "pefpb.com.br";
export const TEST_MAILBOX_COMPANY = /^LAB-E-[a-f0-9]{16}$/;
const LEGACY_TEST_ADDRESS = /^lab-[a-z0-9-]+-([a-f0-9]{16})@pefpb\.com\.br$/;
const SHORT_TEST_USERNAME = /^([a-z]{3,18})(?:[2-9]|[1-9][0-9]+)?$/;
const TEST_MAILBOX_USER = /^usr_lab_[a-f0-9]{16}$/;
const DAY_MS = 86_400_000;

export function testMailboxUserId(companyId: string): string | null {
	return companyId.length === 22 && TEST_MAILBOX_COMPANY.test(companyId) ? `usr_lab_${companyId.slice(6)}` : null;
}

export function legacyTestMailboxUserId(email: string): string | null {
	const match = LEGACY_TEST_ADDRESS.exec(email);
	return match ? `usr_lab_${match[1]}` : null;
}

export function shortTestMailboxBase(username: string): string | null {
	return SHORT_TEST_USERNAME.exec(username)?.[1] ?? null;
}

export function isTestMailboxAddress(email: string, userId?: string): boolean {
	if (LEGACY_TEST_ADDRESS.test(email)) return true;
	const suffix = `@${TEST_MAILBOX_DOMAIN}`;
	return Boolean(userId?.length === 24 && TEST_MAILBOX_USER.test(userId) && email.endsWith(suffix) &&
		shortTestMailboxBase(email.slice(0, -suffix.length)));
}

export function testMailboxExpiry(email: string, role: string, days: number, now: Date, userId?: string): Date | null {
	if (!isTestMailboxAddress(email, userId) || role !== "user" || ![30, 60, 90].includes(days)) return null;
	return new Date(now.getTime() + days * DAY_MS);
}

export function isExpiredTestMailbox(
	account: { id?: string; email: string; role: string; isPrimaryAdmin?: boolean; testMailboxExpiresAt?: Date | null },
	now: Date,
): boolean {
	return account.role === "user" && !account.isPrimaryAdmin && isTestMailboxAddress(account.email, account.id) &&
		!!account.testMailboxExpiresAt && account.testMailboxExpiresAt.getTime() <= now.getTime();
}
