/**
 * Installation profile: switches that adapt the upstream Mailflare product to
 * an internal installation (Luwei Mail) without deleting upstream code, so
 * rebasing on upstream stays a small diff. Set `INTERNAL_INSTALLATION` to
 * false to restore the stock commercial behaviour.
 *
 * These flags only hide commercial surfaces (upgrade prompts, the
 * self-update from upstream). They never grant licensed
 * features: `getLicenseEntitlements` stays the only gate for those.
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
