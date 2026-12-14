const PEFPB_TEST_ADDRESS = /^lab-[a-z0-9-]+-[a-f0-9]{16}@pefpb\.com\.br$/;
const DAY_MS = 86_400_000;

export function testMailboxExpiry(email: string, role: string, days: number, now: Date): Date | null {
	if (!PEFPB_TEST_ADDRESS.test(email) || role !== "user" || ![30, 60, 90].includes(days)) return null;
	return new Date(now.getTime() + days * DAY_MS);
}

export function isExpiredTestMailbox(
	account: { email: string; role: string; isPrimaryAdmin?: boolean; testMailboxExpiresAt?: Date | null },
	now: Date,
): boolean {
	return account.role === "user" && !account.isPrimaryAdmin && PEFPB_TEST_ADDRESS.test(account.email) &&
		!!account.testMailboxExpiresAt && account.testMailboxExpiresAt.getTime() <= now.getTime();
}
