import { eq, sql } from "drizzle-orm";
import { getEnv } from "@/lib/cloudflare";
import { getDb } from "@/db";
import { agentDraftMetadata, messages } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth/cookies";
import { hasValidSessionMutationOrigin } from "@/lib/auth/origin";
import { MAX_ATTACHMENT_COUNT, listMessageAttachments, storeStreamedAttachment } from "@/lib/email/attachments";
import { getOutboundAttachmentMaxMb } from "@/lib/email/attachment-policy";
import { userOwnsDraft } from "../../../utils";
import type { DraftAttachmentUploadParams } from "../types";

/**
 * Adds one file to a draft. The body is the raw file (not multipart), streamed straight into
 * the bucket: a 50 MB attachment never sits in Worker memory, which the form upload would
 * copy three times. `?name=` carries the file name; Content-Type its type.
 */
export async function PUT(request: Request, { params }: DraftAttachmentUploadParams) {
	const { id } = await params;
	const env = getEnv();
	const user = await getCurrentUser(env, request);
	if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
	if (!hasValidSessionMutationOrigin(request)) return Response.json({ error: "Invalid origin" }, { status: 403 });
	const db = getDb(env);
	const [draft] = await db.select().from(messages).where(eq(messages.id, id)).limit(1);
	if (!userOwnsDraft(draft, user.id)) return Response.json({ error: "Draft not found" }, { status: 404 });

	const name = new URL(request.url).searchParams.get("name")?.trim();
	const size = Number(request.headers.get("content-length"));
	if (!name || !request.body || !Number.isSafeInteger(size) || size <= 0) {
		return Response.json({ error: "Send the file as the request body, with its name and length" }, { status: 400 });
	}
	const maxBytes = (await getOutboundAttachmentMaxMb(env)) * 1_000_000;
	const existing = await listMessageAttachments(env, id);
	if (existing.length + 1 > MAX_ATTACHMENT_COUNT || size > maxBytes || existing.reduce((total, file) => total + file.size, 0) + size > maxBytes) {
		return Response.json({ error: "Draft attachments exceed the allowed count or outgoing size limit" }, { status: 400 });
	}
	try {
		const type = request.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
		const attachment = await storeStreamedAttachment(env, id, { filename: name, type, size, body: request.body });
		await db.update(agentDraftMetadata).set({ revision: sql`${agentDraftMetadata.revision} + 1`, humanEditedAt: new Date() }).where(eq(agentDraftMetadata.draftId, id));
		return Response.json({ attachments: [attachment] });
	} catch (error) {
		return Response.json({ error: error instanceof Error ? error.message : "Could not add attachment" }, { status: 400 });
	}
}
