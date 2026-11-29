type LabeledMailbox = { id: string; localPart: string; hostname: string };

/**
 * Short, unambiguous names for the unified view: the domain's first label ("pefpb", "luweidev"),
 * the whole domain when two domains share that label, and the address part when one domain holds
 * several of the person's mailboxes ("contato@pefpb").
 */
export function getMailboxLabels(mailboxes: readonly LabeledMailbox[]): Map<string, string> {
	const byHost = new Map<string, number>();
	const hostsByShort = new Map<string, Set<string>>();
	for (const mailbox of mailboxes) {
		const host = mailbox.hostname.toLowerCase();
		byHost.set(host, (byHost.get(host) ?? 0) + 1);
		const short = host.split(".")[0];
		if (!hostsByShort.has(short)) hostsByShort.set(short, new Set());
		hostsByShort.get(short)!.add(host);
	}
	const labels = new Map<string, string>();
	for (const mailbox of mailboxes) {
		const host = mailbox.hostname.toLowerCase();
		const short = host.split(".")[0];
		const domain = (hostsByShort.get(short)?.size ?? 0) > 1 ? host : short;
		labels.set(mailbox.id, (byHost.get(host) ?? 0) > 1 ? `${mailbox.localPart}@${domain}` : domain);
	}
	return labels;
}
