import { EXTERNAL_ACCOUNT_ROUTING_STATUS } from "@/lib/mailboxes/domain-addresses-utils";

/**
 * Se o aviso de DNS por configurar vale para este domínio. O domínio de uma conta Google
 * conectada (gmail.com) fica de fora: o DNS não é nosso e os e-mails chegam pela API do Gmail.
 */
export function needsDnsSetup(domain: { dnsSkipped?: boolean; routingStatus?: string | null }): boolean {
	return !!domain.dnsSkipped && domain.routingStatus !== EXTERNAL_ACCOUNT_ROUTING_STATUS;
}
