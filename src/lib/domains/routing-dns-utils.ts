import type { CfDnsRecord, CfEmailRoutingSettings } from "@/lib/cloudflare-api.types";

const normalizeName = (name?: string) => (name ?? "").toLowerCase().replace(/\.$/, "");

const recordKey = (record: CfDnsRecord) => `${record.type} ${normalizeName(record.name)} ${record.content}`;

/**
 * Splits the records Email Routing needs into those in place and those Cloudflare reports as
 * missing. Settings cover the whole zone, so only errors about `hostname` itself count: the apex
 * and a subdomain can be separate domains here. While routing is off nothing is claimed either
 * way, since the needed list is returned even for a zone whose mail lives elsewhere.
 */
export function getRoutingDnsState(
	hostname: string,
	needed: CfDnsRecord[],
	settings: CfEmailRoutingSettings,
): { records: CfDnsRecord[]; missing: CfDnsRecord[] } {
	if (!settings.enabled) return { records: [], missing: [] };
	const host = normalizeName(hostname);
	const belongsToHost = (record: CfDnsRecord) => {
		const name = normalizeName(record.name);
		return name === host || name.endsWith(`._domainkey.${host}`);
	};
	const missing = (settings.errors ?? [])
		.flatMap((error) => (error.missing ? [error.missing] : []))
		.filter(belongsToHost);
	const missingKeys = new Set(missing.map(recordKey));
	return {
		records: needed.filter((record) => belongsToHost(record) && !missingKeys.has(recordKey(record))),
		missing,
	};
}
