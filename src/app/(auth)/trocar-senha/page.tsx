import { AuthGuard } from "@/components/auth/auth-guard";
import { authPageMetadata } from "../auth-metadata";
import { ChangePasswordClient } from "./change-password-client";

export const dynamic = "force-dynamic";

export const generateMetadata = () => authPageMetadata("auth.forceChange.title");

export default function ChangePasswordPage() {
	return (
		<AuthGuard>
			<ChangePasswordClient />
		</AuthGuard>
	);
}
