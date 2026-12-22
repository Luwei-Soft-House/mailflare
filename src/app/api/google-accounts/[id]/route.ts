import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/api/auth";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { getEnv } from "@/lib/cloudflare";
import { disconnectGoogleAccount, syncGoogleAccount } from "@/lib/gmail/oauth-connect";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

async function authorize(request: Request) {
	const env = getEnv();
	const auth = await requireSessionUser(env, request);
	if (auth.error) return { env, error: auth.error } as const;
	if (!hasValidSessionMutationOrigin(request)) return { env, error: NextResponse.json({ error: "Invalid origin" }, { status: 403 }) } as const;
	return { env, userId: auth.user.id, error: null } as const;
}

/** "Sincronizar agora" numa conta que a própria pessoa conectou. */
export async function POST(request: Request, { params }: Params) {
	const auth = await authorize(request);
	if (auth.error) return auth.error;
	const link = await syncGoogleAccount(auth.env, auth.userId, (await params).id);
	if (!link) return NextResponse.json({ error: "Google account not found" }, { status: 404 });
	return NextResponse.json({ link }, { headers: { "Cache-Control": "no-store" } });
}

/** Desconecta uma conta que a própria pessoa conectou; as mensagens já copiadas ficam. */
export async function DELETE(request: Request, { params }: Params) {
	const auth = await authorize(request);
	if (auth.error) return auth.error;
	if (!(await disconnectGoogleAccount(auth.env, auth.userId, (await params).id))) return NextResponse.json({ error: "Google account not found" }, { status: 404 });
	return NextResponse.json({ ok: true });
}
