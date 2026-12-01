import { NextResponse } from "next/server";
import { installerContentType, isDesktopPlatform, matchesIfRange } from "@/lib/desktop/download-utils";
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
	const unavailable = () => NextResponse.redirect(new URL("/download?indisponivel=1", request.url), 302);
	const download = await getDesktopDownload(platform);
	if (!download) return unavailable();

	const range = request.headers.get("range");
	const ifRange = request.headers.get("if-range");
	const read = (withRange: boolean) =>
		// Sempre GET: o host dos arquivos do GitHub recusa HEAD nos links assinados; para HEAD
		// o corpo é descartado abaixo e só os cabeçalhos seguem.
		fetch(download.url, { redirect: "follow", headers: withRange && range ? { range } : undefined });

	let upstream: Response;
	try {
		upstream = await read(true);
		// O GitHub ignora If-Range. Se o download retomado é de outra versão do arquivo
		// (validador não bate), manda o arquivo inteiro em vez de misturar pedaços.
		if (upstream.status === 206 && ifRange && !matchesIfRange(ifRange, upstream.headers)) {
			await upstream.body?.cancel();
			upstream = await read(false);
		}
	} catch (error) {
		console.error("[download desktop] rede indisponível", platform, error);
		return unavailable();
	}
	if (!upstream.ok && upstream.status !== 206) {
		console.error("[download desktop] falha ao ler o instalador", platform, upstream.status);
		await upstream.body?.cancel();
		return unavailable();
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
	if (method === "HEAD") {
		await upstream.body?.cancel();
		return new Response(null, { status: upstream.status, headers });
	}
	return new Response(upstream.body, { status: upstream.status, headers });
}

export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
	return serve(request, (await params).platform, "GET");
}

export async function HEAD(request: Request, { params }: { params: Promise<{ platform: string }> }) {
	return serve(request, (await params).platform, "HEAD");
}
