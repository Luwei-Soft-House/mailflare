import { NextResponse } from "next/server";
import { getEnv } from "@/lib/cloudflare";
import { authenticateAdminApiKey } from "@/lib/api/admin-auth";
import { getDomainForUser } from "@/lib/domains/service";
import { setupResendDomain, verifyResendDomainView } from "@/lib/domains/resend-domain";

type Params = { params: Promise<{ id: string }> };

/** Admin API twin of POST /api/domains/[id]/resend for `setup` and `verify`. */
export async function POST(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "domains");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const { id } = await params;
	const domain = await getDomainForUser(env, auth.userId, id);
	if (!domain) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const body = (await request.json().catch(() => ({}))) as { action?: unknown };
	if (body.action !== "setup" && body.action !== "verify") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
	try {
		const resend = body.action === "setup" ? await setupResendDomain(env, domain) : await verifyResendDomainView(env, domain);
		return NextResponse.json({ resend }, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : "Resend request failed" }, { status: 502 });
	}
}
