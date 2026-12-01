import { NextResponse } from "next/server";
import { installerContentType, isDesktopPlatform } from "@/lib/desktop/download-utils";
import { getDesktopDownload } from "@/lib/desktop/releases";

/** Cabeçalhos do GitHub que podem seguir para quem baixa (retomada de download incluída). */
const PASSTHROUGH = ["content-length", "content-range", "accept-ranges", "etag", "last-modified"];

/**
 * GET /download/windows | mac | linux | linux-deb | linux-arm64 | linux-deb-arm64
 *
 * Entrega o instalador da versão mais recente pelo próprio domínio: o arquivo é
 * lido da Release e repassado em stream, então quem baixa nunca sai de
 * mail.luwei.com.br nem vê a página do GitHub.
 */
async function serve(request: Request, platform: string, method: "GET" | "HEAD") {
	if (!isDesktopPlatform(platform)) return NextResponse.redirect(new URL("/download", request.url), 302);
	const download = await getDesktopDownload(platform);
	if (!download) return NextResponse.redirect(new URL("/download?indisponivel=1", request.url), 302);

	const range = request.headers.get("range");
	const upstream = await fetch(download.url, {
		method,
		redirect: "follow",
		headers: range ? { range } : undefined,
	});
	if (!upstream.ok && upstream.status !== 206) {
		console.error("[download desktop] falha ao ler o instalador", platform, upstream.status);
		await upstream.body?.cancel();
		return NextResponse.redirect(new URL("/download?indisponivel=1", request.url), 302);
	}

	const headers = new Headers({
		"content-type": installerContentType(download.file),
		"content-disposition": `attachment; filename="${download.file}"`,
		"cache-control": "private, max-age=300",
		"x-content-type-options": "nosniff",
	});
	for (const name of PASSTHROUGH) {
		const value = upstream.headers.get(name);
		if (value) headers.set(name, value);
	}
	return new Response(method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
}

export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
	return serve(request, (await params).platform, "GET");
}

export async function HEAD(request: Request, { params }: { params: Promise<{ platform: string }> }) {
	return serve(request, (await params).platform, "HEAD");
}
