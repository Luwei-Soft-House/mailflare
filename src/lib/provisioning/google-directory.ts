import { getGmailAccessToken } from "@/lib/gmail/auth-utils";
import { getServiceAccount } from "@/lib/gmail/api";
import type { GoogleServiceAccount } from "@/lib/gmail/gmail-types";
import type { DirectoryUser } from "./provisioning-types";

export const DIRECTORY_USER_SCOPE = "https://www.googleapis.com/auth/admin.directory.user";
export const DIRECTORY_SECURITY_SCOPE = "https://www.googleapis.com/auth/admin.directory.user.security";
const BASE = "https://admin.googleapis.com/admin/directory/v1/users";

export class DirectoryApiError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
		this.name = "DirectoryApiError";
	}
}

/**
 * Admin do Google Workspace que a conta de serviço representa para criar, travar e suspender
 * usuários. Sem ele a integração só vincula contas Google que já existem.
 */
export function getDirectoryAdminEmail(env: CloudflareEnv): string | null {
	const value = (env as { GOOGLE_DIRECTORY_ADMIN_EMAIL?: string }).GOOGLE_DIRECTORY_ADMIN_EMAIL?.trim().toLowerCase();
	return value || null;
}

export type DirectoryClientOptions = { fetch?: typeof fetch; now?: () => number };

/** As chamadas da Admin SDK (Directory API) que o provisionamento usa. */
export class GoogleDirectoryClient {
	private readonly fetcher: typeof fetch;

	constructor(
		private readonly account: GoogleServiceAccount,
		private readonly adminEmail: string,
		private readonly options: DirectoryClientOptions = {},
	) {
		this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
	}

	static fromEnv(env: CloudflareEnv, options?: DirectoryClientOptions): GoogleDirectoryClient | null {
		const adminEmail = getDirectoryAdminEmail(env);
		if (!adminEmail || !(env as { GOOGLE_SERVICE_ACCOUNT_JSON?: string }).GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) return null;
		return new GoogleDirectoryClient(getServiceAccount(env), adminEmail, options);
	}

	private async request<T>(path: string, init: RequestInit = {}, scope = DIRECTORY_USER_SCOPE): Promise<T | null> {
		const token = await getGmailAccessToken(this.account, this.adminEmail, { ...this.options, scope });
		const headers = new Headers(init.headers);
		headers.set("Authorization", `Bearer ${token}`);
		if (init.body) headers.set("Content-Type", "application/json");
		const response = await this.fetcher(`${BASE}${path}`, { ...init, headers });
		if (response.status === 404) return null;
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
			throw new DirectoryApiError(response.status, body?.error?.message ?? `Google Directory respondeu ${response.status}`);
		}
		if (response.status === 204) return {} as T;
		return (await response.json().catch(() => ({}))) as T;
	}

	async getUser(email: string): Promise<DirectoryUser | null> {
		const user = await this.request<{ primaryEmail?: string; suspended?: boolean; isAdmin?: boolean }>(`/${encodeURIComponent(email)}`);
		if (!user?.primaryEmail) return null;
		return { primaryEmail: user.primaryEmail.toLowerCase(), suspended: !!user.suspended, isAdmin: !!user.isAdmin };
	}

	async createUser(input: { email: string; givenName: string; familyName: string; password: string; recoveryEmail?: string | null }): Promise<DirectoryUser> {
		const user = await this.request<{ primaryEmail?: string }>("", {
			method: "POST",
			body: JSON.stringify({
				primaryEmail: input.email,
				name: { givenName: input.givenName, familyName: input.familyName },
				password: input.password,
				changePasswordAtNextLogin: true,
				...(input.recoveryEmail ? { recoveryEmail: input.recoveryEmail } : {}),
			}),
		});
		return { primaryEmail: (user?.primaryEmail ?? input.email).toLowerCase(), suspended: false };
	}

	async setSuspended(email: string, suspended: boolean): Promise<void> {
		await this.request(`/${encodeURIComponent(email)}`, { method: "PUT", body: JSON.stringify({ suspended }) });
	}

	/** Troca a senha (a pessoa troca no próximo login) sem suspender: a caixa continua recebendo. */
	async resetPassword(email: string, password: string): Promise<void> {
		await this.request(`/${encodeURIComponent(email)}`, {
			method: "PUT",
			body: JSON.stringify({ password, changePasswordAtNextLogin: true }),
		});
	}

	/** Encerra as sessões web e de dispositivos. Exige o escopo de segurança, autorizado à parte. */
	async signOut(email: string): Promise<void> {
		await this.request(`/${encodeURIComponent(email)}/signOut`, { method: "POST" }, DIRECTORY_SECURITY_SCOPE);
	}
}
