/**
 * Links de download do app desktop (pasta desktop/). Os instaladores ficam nas
 * Releases do GitHub; mail.luwei.com.br/download/<plataforma> lê o arquivo de
 * atualização da Release mais recente (o mesmo que o app usa para se atualizar)
 * e redireciona direto para o instalador, sem a pessoa passar pelo GitHub.
 */
export const DESKTOP_RELEASES = "https://github.com/Luwei-Soft-House/mailflare/releases";

export type DesktopPlatform = "windows" | "mac" | "linux" | "linux-deb";

export const DESKTOP_PLATFORMS: Record<DesktopPlatform, { feed: string; extension: string }> = {
	windows: { feed: "latest.yml", extension: ".exe" },
	mac: { feed: "latest-mac.yml", extension: ".dmg" },
	linux: { feed: "latest-linux.yml", extension: ".AppImage" },
	"linux-deb": { feed: "latest-linux.yml", extension: ".deb" },
};

export function isDesktopPlatform(value: string): value is DesktopPlatform {
	return Object.hasOwn(DESKTOP_PLATFORMS, value);
}

export interface UpdateFeedFile {
	url: string;
	size: number | null;
}

export interface UpdateFeed {
	version: string;
	releaseDate: string | null;
	files: UpdateFeedFile[];
}

/** Lê o latest*.yml gerado pelo electron-builder (versão, data e arquivos com tamanho). */
export function parseUpdateFeed(text: string): UpdateFeed | null {
	const version = /^version:\s*['"]?([0-9A-Za-z.+-]+)['"]?\s*$/m.exec(text)?.[1];
	if (!version) return null;
	const releaseDate = /^releaseDate:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)?.[1] ?? null;
	const files: UpdateFeedFile[] = [];
	for (const block of text.split(/^\s*-\s+(?=url:)/m).slice(1)) {
		const url = /^url:\s*['"]?([^'"\s]+)['"]?/.exec(block)?.[1];
		if (!url) continue;
		const size = /^\s*size:\s*(\d+)/m.exec(block)?.[1];
		files.push({ url, size: size ? Number(size) : null });
	}
	return { version, releaseDate, files };
}

/**
 * Escolhe o instalador da plataforma. No Windows prefere o instalador único
 * (x64 + ARM, sem sufixo de arquitetura); no Linux, o x64.
 */
export function pickInstaller(files: UpdateFeedFile[], extension: string): UpdateFeedFile | null {
	const matching = files.filter(({ url }) => url.endsWith(extension) && /^[\w.+-]+$/.test(url));
	if (matching.length === 0) return null;
	return (
		matching.find(({ url }) => extension === ".exe" && /-win\.exe$/.test(url)) ??
		matching.find(({ url }) => /(x86_64|amd64|x64|universal)/.test(url)) ??
		matching[0]
	);
}

export function installerUrl(version: string, file: string): string {
	return `${DESKTOP_RELEASES}/download/desktop-v${encodeURIComponent(version)}/${encodeURIComponent(file)}`;
}

/** Sistema sugerido a partir do User-Agent de quem abre a página. */
export function detectDesktopPlatform(userAgent: string | null | undefined): DesktopPlatform | null {
	const ua = userAgent ?? "";
	if (/Windows/i.test(ua)) return "windows";
	if (/Mac OS X|Macintosh/i.test(ua) && !/iPhone|iPad/i.test(ua)) return "mac";
	if (/Linux/i.test(ua) && !/Android/i.test(ua)) return "linux";
	return null;
}

export function formatInstallerSize(bytes: number | null): string | null {
	if (!bytes || bytes <= 0) return null;
	return `${Math.round(bytes / 1_000_000)} MB`;
}

export function formatReleaseDate(iso: string | null): string | null {
	if (!iso) return null;
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Sao_Paulo" }).format(date);
}

/** Rota do servidor que redireciona para o instalador (route handler, não página). */
export function downloadPath(platform: DesktopPlatform): string {
	return `/download/${platform}`;
}
