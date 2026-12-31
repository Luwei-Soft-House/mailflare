import type { WebSocket } from "ws";
import { getUserMailRevision } from "@/lib/realtime/revision";
import { isRealtimeAccessOverdue, REALTIME_RECHECK_CLOSE_CODE } from "@/lib/realtime/access";
import type { RevisionPing, RevisionNotification } from "@/lib/realtime/types";

/**
 * Per-user WebSocket fan-out, standing in for the RealtimeHub Durable
 * Object. The HTTP server hands accepted sockets to `attach`; the
 * `REALTIME.getByName(userId).fetch("/notify")` calls the app already makes
 * land in `notify`.
 */
export class RealtimeHubRegistry {
	private readonly sockets = new Map<string, Set<WebSocket>>();
	private env: CloudflareEnv | null = null;

	bindEnv(env: CloudflareEnv) {
		this.env = env;
	}

	/** Prazo das conexões de sessão aberta pelo Luwei Flow; as demais não têm prazo. */
	private readonly deadlines = new WeakMap<WebSocket, number>();

	private closeIfOverdue(socket: WebSocket): boolean {
		if (!isRealtimeAccessOverdue(this.deadlines.get(socket))) return false;
		socket.close(REALTIME_RECHECK_CLOSE_CODE, "Session check due");
		return true;
	}

	attach(userId: string, socket: WebSocket, until: number | null = null) {
		const set = this.sockets.get(userId) ?? new Set();
		set.add(socket);
		this.sockets.set(userId, set);
		let expiryTimer: ReturnType<typeof setTimeout> | undefined;
		if (until !== null) {
			this.deadlines.set(socket, until);
			// O temporizador pode disparar 1 ms antes do prazo; sem reagendar, a conexão ociosa
			// ficaria aberta depois de vencida.
			const scheduleClose = () => {
				expiryTimer = setTimeout(() => {
					if (!this.closeIfOverdue(socket)) scheduleClose();
				}, Math.max(0, until - Date.now()));
				expiryTimer.unref();
			};
			scheduleClose();
		}
		socket.on("message", (data) => {
			if (this.closeIfOverdue(socket)) return;
			const message = data.toString();
			if (message === "ping") {
				socket.send("pong");
				return;
			}
			void (async () => {
				let ping: RevisionPing;
				try { ping = JSON.parse(message) as RevisionPing; } catch { return; }
				if (ping.type !== "ping" || !this.env) return;
				const revision = await getUserMailRevision(this.env, userId);
				const notification: RevisionNotification = { type: "revision", revision, changed: ping.revision !== null && ping.revision !== revision };
				if (!this.closeIfOverdue(socket)) socket.send(JSON.stringify(notification));
			})().catch(() => socket.close(1011, "Revision lookup failed"));
		});
		socket.on("close", () => {
			clearTimeout(expiryTimer);
			set.delete(socket);
			if (set.size === 0) this.sockets.delete(userId);
		});
	}

	notify(userId: string, payload: unknown) {
		const message = JSON.stringify(payload);
		for (const socket of this.sockets.get(userId) ?? []) {
			if (this.closeIfOverdue(socket)) continue;
			try {
				socket.send(message);
			} catch {
				socket.close(1011, "Delivery failed");
			}
		}
	}

	connections() {
		let total = 0;
		for (const set of this.sockets.values()) total += set.size;
		return total;
	}

	/** The `DurableObjectNamespace` surface the app uses: `getByName(id).fetch(...)`. */
	namespace(): DurableObjectNamespace {
		const notify = (userId: string, payload: unknown) => this.notify(userId, payload);
		const stub = (userId: string) => ({
			async fetch(input: RequestInfo | URL, init?: RequestInit) {
				const request = input instanceof Request ? input : new Request(input, init);
				const url = new URL(request.url);
				if (url.pathname === "/notify" && request.method === "POST") {
					notify(userId, await request.json());
					return new Response(null, { status: 204 });
				}
				return new Response("Not found", { status: 404 });
			},
		});
		return {
			getByName: (name: string) => stub(name),
			idFromName: (name: string) => ({ toString: () => name, name }),
			get: (id: { toString(): string }) => stub(id.toString()),
		} as unknown as DurableObjectNamespace;
	}
}
