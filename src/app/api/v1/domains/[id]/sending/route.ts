import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { domains } from "@/db/schema";
import { getEnv } from "@/lib/cloudflare";
import { authenticateAdminApiKey } from "@/lib/api/admin-auth";
import { getDomainForUser } from "@/lib/domains/service";

type Params = { params: Promise<{ id: string }> };

// Cloudflare sending also provisions DNS and handles MX conflicts; that flow stays in the dashboard.
const schema = z.object({ provider: z.enum(["none", "resend", "ses"]) });

/** Admin API twin of PUT /api/domains/[id]/sending for providers that need no DNS change here. */
export async function PUT(request: Request, { params }: Params) {
	const env = getEnv();
	const auth = await authenticateAdminApiKey(env, request, "domains");
	if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	const { id } = await params;
	const domain = await getDomainForUser(env, auth.userId, id);
	if (!domain) return NextResponse.json({ error: "Not found" }, { status: 404 });
	const parsed = schema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return NextResponse.json({ error: "Unknown sending provider" }, { status: 400 });
	await getDb(env).update(domains).set({ sendingProvider: parsed.data.provider }).where(eq(domains.id, domain.id));
	return NextResponse.json({ domain: await getDomainForUser(env, auth.userId, id) }, { headers: { "Cache-Control": "no-store" } });
}
