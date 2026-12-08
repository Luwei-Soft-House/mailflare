export type DomainProvisioningMode = "native" | "google_workspace" | "unavailable";

/** O que fazer com a conta Google de quem sai: `lock` troca a senha e encerra sessões (continua recebendo); `suspend` suspende no Google. */
export type GoogleOffboardingAction = "none" | "lock" | "suspend";

export type DirectoryUser = {
	primaryEmail: string;
	suspended: boolean;
	isAdmin?: boolean;
};

export type ProvisionedGoogleAccount = {
	status: "existing" | "created" | "skipped";
	/** Só quando a conta Google acabou de ser criada: entregue uma vez, nunca armazenada pelo Mail. */
	temporaryPassword?: string;
};

export type GmailLinkOutcome = { status: "linked" | "pending" | "not_applicable"; error?: string };
