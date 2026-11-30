import type { Metadata } from "next";
import { headers } from "next/headers";
import { getHomeBranding } from "@/app/home-server-utils";
import { DesktopDownloadCards } from "@/components/desktop/download-cards";
import { LandingHeader } from "@/components/desktop/landing-header";
import { detectDesktopPlatform, isArmLinux } from "@/lib/desktop/download-utils";
import { getDesktopDownloads } from "@/lib/desktop/releases";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
	const { appName } = await getHomeBranding();
	return { title: `Baixar o app - ${appName}`, description: `Instale o ${appName} no Windows, macOS ou Linux.` };
}

export default async function DownloadPage() {
	const [branding, downloads, requestHeaders] = await Promise.all([getHomeBranding(), getDesktopDownloads(), headers()]);
	const iconSrc = branding.hasCustomIcon ? "/api/branding/icon" : "/icon-96.png";
	return (
		<div className="min-h-dvh bg-[#f6f8fc] text-neutral-900">
			<LandingHeader appName={branding.appName} iconSrc={iconSrc} />
			<main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 md:pt-14">
				<div className="mb-10 text-center">
					<h1 className="text-4xl font-semibold tracking-tight text-neutral-950">Baixe o {branding.appName}</h1>
					<p className="mx-auto mt-3 max-w-xl text-neutral-600">
						O mesmo e-mail do navegador, como app no seu computador. Instale, entre com seu e-mail e senha e pronto.
					</p>
				</div>
				<DesktopDownloadCards
					downloads={downloads}
					suggested={detectDesktopPlatform(requestHeaders.get("user-agent"))}
					armLinux={isArmLinux(requestHeaders.get("user-agent"))}
				/>
			</main>
		</div>
	);
}
