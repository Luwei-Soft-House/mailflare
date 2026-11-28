import { eq } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { licenseSettings } from "@/db/schema";
import { isInternalTeamGranted } from "@/lib/installation";

export async function isTeamMailboxSharingEnabled(db: AppDatabase): Promise<boolean> {
	// Instalação interna: o plano Team é concedido em getLicenseEntitlements.
	if (isInternalTeamGranted()) return true;
	try {
		const [license] = await db
			.select({ plan: licenseSettings.plan, state: licenseSettings.state })
			.from(licenseSettings)
			.where(eq(licenseSettings.id, "default"))
			.limit(1);

		return license?.plan === "team" && license.state === "active";
	} catch {
		return false;
	}
}
