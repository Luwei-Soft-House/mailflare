import { DurableObject } from "cloudflare:workers";
import { getUserMailRevision } from "./revision";
import { isRealtimeAccessOverdue, REALTIME_RECHECK_CLOSE_CODE } from "./access";
import type { NewMessageNotification, AgentDraftNotification, RevisionPing, RevisionNotification } from "./types";

export class RealtimeHub extends DurableObject<CloudflareEnv> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);

		if (url.pathname === "/connect") {
			if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
				return new Response("Expected WebSocket upgrade", { status: 426 });
			}

			const pair = new WebSocketPair();
			const client = pair[0];
			const server = pair[1];
			const userId = request.headers.get("X-Mailflare-Realtime-User");
			if (!userId) return new Response("Unauthorized", { status: 401 });
			// Sessão aberta pelo Luwei Flow: a conexão vale até a próxima reverificação.
			const until = Number(request.headers.get("X-Mailflare-Realtime-Until"));
			this.ctx.acceptWebSocket(server);
			const deadline = Number.isFinite(until) && until > 0 ? until : undefined;
			server.serializeAttachment({ userId, until: deadline });
			if (deadline !== undefined) {
				await this.ctx.blockConcurrencyWhile(async () => {
					const alarm = await this.ctx.storage.getAlarm();
					if (alarm === null || deadline < alarm) await this.ctx.storage.setAlarm(deadline);
				});
			}

			return new Response(null, { status: 101, webSocket: client });
		}

		if (url.pathname === "/notify" && request.method === "POST") {
			const payload = (await request.json()) as NewMessageNotification | AgentDraftNotification;
			const message = JSON.stringify(payload);

			for (const socket of this.ctx.getWebSockets()) {
				if (this.closeIfOverdue(socket)) continue;
				try {
					socket.send(message);
				} catch {
					socket.close(1011, "Delivery failed");
				}
			}

			return new Response(null, { status: 204 });
		}

		return new Response("Not found", { status: 404 });
	}

	async alarm(): Promise<void> {
		await this.ctx.blockConcurrencyWhile(async () => {
			let next = Infinity;
			for (const socket of this.ctx.getWebSockets()) {
				if (this.closeIfOverdue(socket)) continue;
				const attachment = socket.deserializeAttachment() as { until?: number } | null;
				if (attachment?.until !== undefined) next = Math.min(next, attachment.until);
			}
			if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
		});
	}

	/** Conexão com prazo vencido é fechada em vez de receber o aviso; o cliente reconecta e é reverificado. */
	private closeIfOverdue(socket: WebSocket): boolean {
		const attachment = socket.deserializeAttachment() as { until?: number } | null;
		if (!isRealtimeAccessOverdue(attachment?.until)) return false;
		socket.close(REALTIME_RECHECK_CLOSE_CODE, "Session check due");
		return true;
	}

	async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
		if (this.closeIfOverdue(socket)) return;
		if (message === "ping") {
			socket.send("pong");
			return;
		}
		if (typeof message !== "string") return;
		let ping: RevisionPing;
		try {
			ping = JSON.parse(message) as RevisionPing;
		} catch {
			return;
		}
		if (ping.type !== "ping") return;
		const userId = socket.deserializeAttachment() as { userId?: string } | null;
		if (!userId?.userId) return;
		try {
			const revision = await getUserMailRevision(this.env, userId.userId);
			const notification: RevisionNotification = { type: "revision", revision, changed: ping.revision !== null && ping.revision !== revision };
			if (!this.closeIfOverdue(socket)) socket.send(JSON.stringify(notification));
		} catch {
			socket.close(1011, "Revision lookup failed");
		}
	}
}
