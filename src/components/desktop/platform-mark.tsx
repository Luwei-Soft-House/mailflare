import type { DesktopPlatform } from "@/lib/desktop/download-utils";

/** Marca simples de cada sistema para os cartões de download. */
export function PlatformMark({ platform, className = "h-6 w-6" }: { platform: DesktopPlatform; className?: string }) {
	if (platform === "windows") {
		return (
			<svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
				<path d="M3 5.1 10.4 4v7.2H3V5.1Zm8.4-1.3L21 2.5v8.7h-9.6V3.8ZM3 12.8h7.4V20L3 18.9v-6.1Zm8.4 0H21v8.7l-9.6-1.3v-7.4Z" />
			</svg>
		);
	}
	if (platform === "mac") {
		return (
			<svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
				<path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.4 1.2 9.8.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.1-.8 1.5 0 1.9.8 3.2.8 1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8 0 0-2.5-1-2.5-3.9ZM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4Z" />
			</svg>
		);
	}
	return (
		<svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
			<rect x="3" y="4" width="18" height="14" rx="2.5" />
			<path d="m7 9 3 2.5L7 14M12.5 14H17M8 21h8" />
		</svg>
	);
}
