import { NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/cloudflare";
import { authenticateAdminApiKey } from "@/lib/api/admin-auth";
import { getDomainForUser } from "@/lib/domains/service";
import { setupReceiving } from "@/lib/domains/receiving";
import { MxConflictError } from "@/lib/domains/receiving-dns";

type Params = { params: Promise<{ id: string; provider: string }> };
const providerSchema = z.enum(["cloudflare", "resend", "ses"]);
const originOf = (env: CloudflareEnv, request: Request) => env.APP_URL?.trim() || new URL(request.url).origin;

/**
 * Admin API twin of POST /api/domains/[id]/receiving/[provider]: creates what the provider needs
 * and points the MX at it. Other MX records answer 409 MX_CONFLICT until retried with replaceMx.
 */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "domains");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const { id, provider: rawProvider } = await params;
	const domain = await getDomainForUser(env, auth.userId, id);
	if (!domain) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const provider = providerSchema.safeParse(rawProvider);
	if (!provider.success) return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
	const body = (await request.json().catch(() => ({}))) as { replaceMx?: unknown };
	try {
		await setupReceiving(env, domain, provider.data, originOf(env, request), { replaceMx: body.replaceMx === true });
		return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		if (error instanceof MxConflictError) return NextResponse.json({ error: error.message, code: error.code, records: error.records }, { status: 409 });
		return NextResponse.json({ error: error instanceof Error ? error.message : "Setup failed" }, { status: 502 });
	}
}
