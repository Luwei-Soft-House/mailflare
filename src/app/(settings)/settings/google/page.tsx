import { Suspense } from "react";
import { GoogleAccountsSettings } from "@/components/settings/google-accounts-settings";

export default function GoogleAccountsSettingsPage() {
	return (
		<div className="py-4">
			<Suspense fallback={null}>
				<GoogleAccountsSettings />
			</Suspense>
		</div>
	);
}
