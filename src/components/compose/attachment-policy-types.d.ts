export interface ComposeAttachmentPolicy {
	maxMb: number;
	/** Files above this go out as 30-day download links; null when every file within `maxMb` is attached. */
	linkThresholdBytes: number | null;
	provider?: "cloudflare" | "resend" | "ses" | "gmail";
}
