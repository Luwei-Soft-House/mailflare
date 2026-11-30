import { Download } from "@/components/icons";
import { downloadPath, formatInstallerSize, formatReleaseDate, type DesktopPlatform } from "@/lib/desktop/download-utils";
import type { DesktopDownload } from "@/lib/desktop/releases";
import { PlatformMark } from "./platform-mark";

const CARDS: { platform: Exclude<DesktopPlatform, "linux-deb">; label: string; detail: string; steps: string[] }[] = [
	{
		platform: "windows",
		label: "Windows",
		detail: "Windows 10 e 11 · Intel, AMD e ARM",
		steps: [
			"Abra o arquivo baixado.",
			"Se aparecer “O Windows protegeu o computador”, clique em Mais informações → Executar assim mesmo.",
			"Entre com seu e-mail e senha.",
		],
	},
	{
		platform: "mac",
		label: "macOS",
		detail: "Intel e Apple Silicon (M1 a M4)",
		steps: [
			"Abra o arquivo e arraste o Luwei Mail para Aplicativos.",
			"Na primeira vez: botão direito no app → Abrir → Abrir. Se bloquear, Ajustes do Sistema → Privacidade e Segurança → Abrir Mesmo Assim.",
			"Entre com seu e-mail e senha.",
		],
	},
	{
		platform: "linux",
		label: "Linux",
		detail: "AppImage · qualquer distribuição x64",
		steps: [
			"Botão direito no arquivo → Propriedades → Permitir executar como programa.",
			"Dê dois cliques e entre com seu e-mail e senha.",
		],
	},
];

export function DesktopDownloadCards({
	downloads,
	suggested,
	armLinux = false,
}: {
	downloads: Record<DesktopPlatform, DesktopDownload | null>;
	suggested: DesktopPlatform | null;
	armLinux?: boolean;
}) {
	const ordered = suggested ? [...CARDS].sort((a, b) => Number(b.platform === suggested) - Number(a.platform === suggested)) : CARDS;
	return (
		<div className="flex flex-col gap-6">
			<ul className="grid gap-4 md:grid-cols-3">
				{ordered.map((card) => {
					// Linux em ARM recebe o AppImage arm64 no botão principal.
					const target: DesktopPlatform = card.platform === "linux" && armLinux ? "linux-arm64" : card.platform;
					const download = downloads[target];
					const primary = card.platform === suggested;
					const meta = download
						? [`Versão ${download.version}`, formatReleaseDate(download.releaseDate), formatInstallerSize(download.size)].filter(Boolean).join(" · ")
						: "Versão mais recente";
					return (
						<li
							key={card.platform}
							className={`flex flex-col rounded-2xl border bg-white p-5 ${primary ? "border-blue-300 ring-1 ring-blue-200" : "border-neutral-200"}`}
						>
							<div className="flex items-center gap-3">
								<span className="flex h-11 w-11 items-center justify-center rounded-xl bg-neutral-100 text-neutral-800">
									<PlatformMark platform={card.platform} />
								</span>
								<div className="min-w-0">
									<h3 className="flex items-center gap-2 text-lg font-semibold text-neutral-900">
										{card.label}
										{primary && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">seu sistema</span>}
									</h3>
									<p className="text-xs text-neutral-500">{card.detail}</p>
								</div>
							</div>
							<a
								href={downloadPath(target)}
								className={`mt-5 inline-flex h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold ${primary ? "bg-blue-600 text-white" : "border border-neutral-300 text-neutral-900 hover:bg-neutral-100"}`}
							>
								<Download className="h-4 w-4" />
								Baixar para {card.label}
							</a>
							<p className="mt-2 text-center text-xs text-neutral-500">{meta}</p>
							<ol className="mt-4 list-decimal space-y-1.5 border-t border-neutral-100 pl-5 pt-4 text-xs leading-5 text-neutral-600">
								{card.steps.map((step) => <li key={step}>{step}</li>)}
							</ol>
						</li>
					);
				})}
			</ul>
			<p className="text-center text-sm text-neutral-500">
				Ubuntu/Debian: <a href={downloadPath("linux-deb")} className="font-medium text-neutral-800 underline underline-offset-2">.deb x64</a> ·{" "}
				<a href={downloadPath("linux-deb-arm64")} className="font-medium text-neutral-800 underline underline-offset-2">.deb ARM64</a> · Linux ARM:{" "}
				<a href={downloadPath("linux-arm64")} className="font-medium text-neutral-800 underline underline-offset-2">AppImage ARM64</a>. O app avisa quando sai versão nova e se atualiza com um clique.
			</p>
		</div>
	);
}
