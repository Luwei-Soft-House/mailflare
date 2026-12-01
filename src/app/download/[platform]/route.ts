import { NextResponse } from "next/server";
import { DESKTOP_RELEASES, isDesktopPlatform } from "@/lib/desktop/download-utils";
import { getDesktopDownload } from "@/lib/desktop/releases";

/** GET /download/windows | mac | linux | linux-deb → instalador da versão mais recente. */
export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
	const { platform } = await params;
	if (!isDesktopPlatform(platform)) return NextResponse.redirect(new URL("/download", request.url), 302);
	const download = await getDesktopDownload(platform);
	// Sem o feed, a página da Release mais recente ainda tem todos os instaladores.
	return NextResponse.redirect(download?.url ?? `${DESKTOP_RELEASES}/latest`, 302);
}
