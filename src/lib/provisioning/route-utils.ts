import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { authenticateAdminApiKey, canManageAdminAccounts } from "@/lib/api/admin-auth";
import type { AdminApiKeyScope } from "@/lib/api/scopes-types";

export const mailboxPermissionSchema = z.enum(["read_only", "send_as", "send_on_behalf", "full_access"]);

export const provisionAccountSchema = z.object({
	address: z.string().trim().toLowerCase().email().max(254),
	name: z.string().trim().min(1).max(100),
	/** E-mail pessoal: recebe o link de primeiro acesso e serve para recuperar a senha. */
	resetEmail: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
	sendSetupLink: z.boolean().default(true),
	google: z.object({ createIfMissing: z.boolean().default(true) }).default({ createIfMissing: true }),
});

const delegateSchema = z.object({ userId: z.string().min(1).optional(), email: z.string().trim().toLowerCase().email().optional() })
	.refine((value) => !!value.userId || !!value.email, "userId or email is required");

export const suspendAccountSchema = z.object({
	delegates: z.array(delegateSchema).max(20).default([]),
	permission: mailboxPermissionSchema.default("full_access"),
	google: z.enum(["none", "lock", "suspend"]).default("none"),
});

export const reactivateAccountSchema = z.object({
	google: z.boolean().default(false),
	sendSetupLink: z.boolean().default(true),
});

export const grantAccessSchema = z.object({
	userId: z.string().min(1).optional(),
	email: z.string().trim().toLowerCase().email().optional(),
	permission: mailboxPermissionSchema.default("full_access"),
}).refine((value) => !!value.userId || !!value.email, "userId or email is required");

/** Autentica a chave de admin para um escopo; contas exigem a licença de gestão de contas. */
export async function provisioningAuth(request: Request, scope: AdminApiKeyScope) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, scope);
	if (!auth) return { env, auth: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
	if (scope === "accounts" && !(await canManageAdminAccounts(env))) {
		return { env, auth: null, error: NextResponse.json({ error: "A Pro or Team license is required to manage accounts" }, { status: 403 }) };
	}
	return { env, auth, error: null };
}

/** Origem pública dos links enviados por e-mail. */
export function publicOrigin(env: CloudflareEnv, request: Request): string {
	const configured = env.APP_URL?.trim().replace(/\/+$/, "");
	return configured || new URL(request.url).origin;
}

export function fail(result: { status: number; error: string; code: string }) {
	return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });
}

export async function readJson(request: Request): Promise<unknown> {
	return request.json().catch(() => ({}));
}
