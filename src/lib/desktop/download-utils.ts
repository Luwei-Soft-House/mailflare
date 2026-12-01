/**
 * Links de download do app desktop (pasta desktop/). Os instaladores ficam nas
 * Releases do GitHub; mail.luwei.com.br/download/<plataforma> lê o arquivo de
 * atualização da Release mais recente (o mesmo que o app usa para se atualizar)
 * e redireciona direto para o instalador, sem a pessoa passar pelo GitHub.
 */
export const DESKTOP_RELEASES = "https://github.com/Luwei-Soft-House/mailflare/releases";

export type DesktopPlatform = "windows" | "mac" | "linux" | "linux-deb" | "linux-arm64" | "linux-deb-arm64";
export type DesktopArch = "x64" | "arm64";

/** Windows sai num instalador único (x64 + ARM) e macOS em universal; Linux tem um arquivo por arquitetura. */
export const DESKTOP_PLATFORMS: Record<DesktopPlatform, { feed: string; extension: string; arch: DesktopArch | null }> = {
	windows: { feed: "latest.yml", extension: ".exe", arch: null },
	mac: { feed: "latest-mac.yml", extension: ".dmg", arch: null },
	linux: { feed: "latest-linux.yml", extension: ".AppImage", arch: "x64" },
	"linux-deb": { feed: "latest-linux.yml", extension: ".deb", arch: "x64" },
	"linux-arm64": { feed: "latest-linux-arm64.yml", extension: ".AppImage", arch: "arm64" },
	"linux-deb-arm64": { feed: "latest-linux-arm64.yml", extension: ".deb", arch: "arm64" },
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

const ARM64 = /(arm64|aarch64)/i;
const X64 = /(x86_64|amd64|x64)/i;

/**
 * Escolhe o instalador da plataforma. No Windows prefere o instalador único
 * (x64 + ARM, sem sufixo de arquitetura); no Linux respeita a arquitetura pedida.
 */
export function pickInstaller(files: UpdateFeedFile[], extension: string, arch: DesktopArch | null = null): UpdateFeedFile | null {
	let matching = files.filter(({ url }) => url.endsWith(extension) && /^[\w.+-]+$/.test(url));
	if (arch === "arm64") matching = matching.filter(({ url }) => ARM64.test(url));
	if (arch === "x64") matching = matching.filter(({ url }) => !ARM64.test(url));
	if (matching.length === 0) return null;
	return (
		matching.find(({ url }) => extension === ".exe" && /-win\.exe$/.test(url)) ??
		matching.find(({ url }) => X64.test(url) || /universal/.test(url)) ??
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
	// iPad em "modo desktop" se apresenta como Macintosh, mas mantém o token Mobile/.
	if (/Mac OS X|Macintosh/i.test(ua) && !/iPhone|iPad|Mobile\//i.test(ua)) return "mac";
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

/** Linux em ARM (Raspberry Pi, notebooks ARM) recebe os instaladores arm64. */
export function isArmLinux(userAgent: string | null | undefined): boolean {
	const ua = userAgent ?? "";
	return /Linux/i.test(ua) && !/Android/i.test(ua) && /(aarch64|arm64|armv8)/i.test(ua);
}

/** Tipo do arquivo entregue em /download/<plataforma>. */
export function installerContentType(file: string): string {
	if (file.endsWith(".dmg")) return "application/x-apple-diskimage";
	if (file.endsWith(".exe")) return "application/vnd.microsoft.portable-executable";
	if (file.endsWith(".deb")) return "application/vnd.debian.binary-package";
	return "application/octet-stream";
}

/** If-Range (RFC 9110 §13.1.5): ETag forte idêntico ou data igual ao Last-Modified. */
export function matchesIfRange(ifRange: string, headers: Headers): boolean {
	const value = ifRange.trim();
	if (value.startsWith('"') || value.startsWith("W/")) {
		const etag = headers.get("etag");
		return !value.startsWith("W/") && !!etag && !etag.startsWith("W/") && etag === value;
	}
	const lastModified = headers.get("last-modified");
	return !!lastModified && Date.parse(lastModified) === Date.parse(value);
}
