import {
	DESKTOP_PLATFORMS,
	DESKTOP_RELEASES,
	installerUrl,
	parseUpdateFeed,
	pickInstaller,
	type DesktopPlatform,
} from "./download-utils";

export interface DesktopDownload {
	platform: DesktopPlatform;
	version: string;
	releaseDate: string | null;
	file: string;
	size: number | null;
	url: string;
}

const CACHE_MS = 5 * 60 * 1000;
/** A landing (com o botão Entrar) não pode ficar presa esperando o GitHub. */
const FEED_TIMEOUT_MS = 4000;
const feedCache = new Map<string, { text: string; expires: number }>();

async function readFeed(feed: string): Promise<string | null> {
	const cached = feedCache.get(feed);
	if (cached && cached.expires > Date.now()) return cached.text;
	try {
		const response = await fetch(`${DESKTOP_RELEASES}/latest/download/${feed}`, {
			redirect: "follow",
			signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const text = await response.text();
		feedCache.set(feed, { text, expires: Date.now() + CACHE_MS });
		return text;
	} catch (error) {
		console.error("[desktop] feed indisponível", feed, error);
		return cached?.text ?? null;
	}
}

/**
 * Instalador mais recente de uma plataforma, lido do mesmo latest*.yml que o app
 * usa para se atualizar: publicar uma versão nova atualiza a página e os links.
 */
export async function getDesktopDownload(platform: DesktopPlatform): Promise<DesktopDownload | null> {
	const { feed, extension, arch } = DESKTOP_PLATFORMS[platform];
	const text = await readFeed(feed);
	const parsed = text ? parseUpdateFeed(text) : null;
	const installer = parsed && pickInstaller(parsed.files, extension, arch);
	if (!parsed || !installer) return null;
	return {
		platform,
		version: parsed.version,
		releaseDate: parsed.releaseDate,
		file: installer.url,
		size: installer.size,
		url: installerUrl(parsed.version, installer.url),
	};
}

export async function getDesktopDownloads(): Promise<Record<DesktopPlatform, DesktopDownload | null>> {
	const platforms = Object.keys(DESKTOP_PLATFORMS) as DesktopPlatform[];
	const results = await Promise.all(platforms.map((platform) => getDesktopDownload(platform)));
	return Object.fromEntries(platforms.map((platform, index) => [platform, results[index]])) as Record<DesktopPlatform, DesktopDownload | null>;
}
