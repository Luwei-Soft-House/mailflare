/**
 * Installation profile: switches that adapt the upstream Mailflare product to
 * an internal installation (Luwei Mail) without deleting upstream code, so
 * rebasing on upstream stays a small diff. Set `INTERNAL_INSTALLATION` to
 * false to restore the stock commercial behaviour.
 *
 * Licensed features stay behind `getLicenseEntitlements`. The Team plan is
 * granted without a commercial key only when the Worker variable
 * `INTERNAL_TEAM_LICENSE` is "true" (see `isInternalTeamGranted`): a
 * modification allowed by the AGPL-3.0, for the organization's own use.
 */
export const INTERNAL_INSTALLATION = true;

/** Product name shown in the sidebar credit. */
export const INSTALLATION_NAME = INTERNAL_INSTALLATION ? "Luwei Mail" : "Mailflare";

/** Upsell surfaces: the "Upgrade" pill in the top bar. */
export const SHOW_UPGRADE_PROMPTS = !INTERNAL_INSTALLATION;

/**
 * Self-update from upstream via the `deploy-update.yml` workflow and
 * `GITHUB_UPDATE_TOKEN`/`GITHUB_UPDATE_REPO`. Internal installations deploy
 * only through their own pipeline. Database migrations are unaffected.
 */
export const SELF_UPDATE_ENABLED = !INTERNAL_INSTALLATION;

/** Licence activation page (Paymug keys); unnecessary when Team is granted internally. */
export const SHOW_LICENSE_PAGE = !INTERNAL_INSTALLATION;

/**
 * Server side: grants the Team plan (unlimited accounts, shared mailboxes,
 * branding, forwarding) to an internal installation. Read from the Worker
 * variable `INTERNAL_TEAM_LICENSE` ("true"), falling back to process.env for
 * code paths that have no env at hand (Workers populate it from vars).
 */
export function isInternalTeamGranted(env?: { INTERNAL_TEAM_LICENSE?: string }): boolean {
	const value = env?.INTERNAL_TEAM_LICENSE
		?? (typeof process !== "undefined" ? process.env?.INTERNAL_TEAM_LICENSE : undefined);
	return value === "true";
}
