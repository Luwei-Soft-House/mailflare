import Link from "next/link";
import { ArrowRight, Bell, Download, HardDrive, Inbox, Mail, RefreshCw, Search, ShieldCheck } from "@/components/icons";
import type { DesktopPlatform } from "@/lib/desktop/download-utils";
import type { DesktopDownload } from "@/lib/desktop/releases";
import { DesktopDownloadCards } from "./download-cards";
import { LandingHeader } from "./landing-header";

const FEATURES = [
	{ icon: Inbox, title: "Igual ao navegador", text: "Mesmas caixas, pastas, agenda e drive. Entrou no navegador, está no app." },
	{ icon: Bell, title: "Avisa na hora", text: "Notificação de e-mail novo e contador de não lidas no ícone." },
	{ icon: RefreshCw, title: "Sempre atualizado", text: "Telas novas chegam sozinhas; versões do app pedem só um clique." },
	{ icon: ShieldCheck, title: "Seguro", text: "Mesmo login, com verificação em duas etapas, direto no servidor da Luwei." },
];

const MOCK_ROWS = [
	{ from: "Equipe Luwei", subject: "Planejamento do trimestre", tag: "Equipe" },
	{ from: "Financeiro", subject: "Notas fiscais de novembro", tag: "Anexo" },
	{ from: "Cliente Consmed", subject: "Aprovação do cronograma", tag: "Prioridade" },
	{ from: "Agenda", subject: "Reunião de alinhamento às 14h", tag: "Convite" },
];

export function LuweiLanding({
	appName,
	iconSrc,
	downloads,
	suggested,
	armLinux = false,
}: {
	appName: string;
	iconSrc: string;
	downloads: Record<DesktopPlatform, DesktopDownload | null>;
	suggested: DesktopPlatform | null;
	armLinux?: boolean;
}) {
	const version = downloads.windows?.version ?? downloads.mac?.version ?? downloads.linux?.version;
	return (
		<div className="min-h-dvh bg-[#f6f8fc] text-neutral-900">
			<LandingHeader appName={appName} iconSrc={iconSrc} />

			<main>
				<section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-16 pt-10 sm:px-6 md:pt-16 lg:grid-cols-[1fr_1.05fr]">
					<div className="flex flex-col items-start">
						<span className="mb-5 inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold text-blue-700 shadow-sm">
							<Mail className="h-3.5 w-3.5" />
							E-mail corporativo da Luwei
						</span>
						<h1 className="text-4xl font-semibold leading-[1.05] tracking-tight text-neutral-950 sm:text-5xl lg:text-6xl">
							Seu e-mail de trabalho, no navegador e no computador.
						</h1>
						<p className="mt-5 max-w-xl text-lg leading-8 text-neutral-600">
							Acesse o {appName} de qualquer lugar ou instale o app no Windows, macOS ou Linux. Mesmo login, mesma caixa de entrada.
						</p>
						<div className="mt-8 flex flex-wrap gap-3">
							<Link href="/login" className="inline-flex h-12 items-center gap-2 rounded-full bg-blue-600 px-6 text-sm font-semibold text-white">
								Entrar
								<ArrowRight className="h-4 w-4" />
							</Link>
							<a href="#baixar" className="inline-flex h-12 items-center gap-2 rounded-full border border-neutral-300 bg-white px-6 text-sm font-semibold text-neutral-900 hover:bg-neutral-100">
								<Download className="h-4 w-4" />
								Baixar o app
							</a>
						</div>
						{version && <p className="mt-4 text-xs text-neutral-500">App desktop versão {version}</p>}
					</div>

					<div aria-hidden="true" className="overflow-hidden rounded-[1.75rem] border border-neutral-200 bg-white shadow-[0_30px_80px_-40px_rgba(91,31,166,0.45)]">
						<div className="flex h-10 items-center gap-1.5 border-b border-neutral-100 bg-neutral-50 px-4">
							<span className="h-2.5 w-2.5 rounded-full bg-neutral-300" />
							<span className="h-2.5 w-2.5 rounded-full bg-neutral-300" />
							<span className="h-2.5 w-2.5 rounded-full bg-neutral-300" />
							<span className="ml-3 text-xs font-medium text-neutral-500">{appName}</span>
						</div>
						<div className="grid grid-cols-[150px_1fr]">
							<div className="hidden flex-col gap-1.5 bg-[#f6f8fc] p-3 sm:flex">
								<span className="mb-2 inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-3 text-xs font-semibold text-white">
									<Mail className="h-3.5 w-3.5" /> Escrever
								</span>
								{["Entrada", "Com estrela", "Enviados", "Rascunhos"].map((item, index) => (
									<span key={item} className={`flex items-center justify-between rounded-lg px-3 py-1.5 text-xs ${index === 0 ? "bg-blue-50 font-semibold text-blue-800" : "text-neutral-600"}`}>
										{item}
										{index === 0 && <span>4</span>}
									</span>
								))}
							</div>
							<div className="col-span-2 sm:col-span-1">
								<div className="flex items-center gap-2 p-3">
									<div className="flex h-9 flex-1 items-center gap-2 rounded-full bg-[#eaf1fb] px-3 text-xs text-neutral-500">
										<Search className="h-3.5 w-3.5" /> Pesquisar e-mails
									</div>
								</div>
								<ul className="divide-y divide-neutral-100">
									{MOCK_ROWS.map((row, index) => (
										<li key={row.subject} className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 text-xs">
											<span className="min-w-0">
												<span className={`block truncate ${index < 2 ? "font-semibold text-neutral-900" : "text-neutral-700"}`}>{row.from}</span>
												<span className="block truncate text-neutral-500">{row.subject}</span>
											</span>
											<span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">{row.tag}</span>
										</li>
									))}
								</ul>
							</div>
						</div>
					</div>
				</section>

				<section className="mx-auto grid max-w-6xl gap-4 px-4 pb-16 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
					{FEATURES.map(({ icon: Icon, title, text }) => (
						<div key={title} className="rounded-2xl bg-white p-5">
							<Icon className="h-5 w-5 text-blue-600" />
							<h2 className="mt-3 text-base font-semibold text-neutral-900">{title}</h2>
							<p className="mt-1 text-sm leading-6 text-neutral-600">{text}</p>
						</div>
					))}
				</section>

				<section id="baixar" className="mx-auto max-w-6xl scroll-mt-6 px-4 pb-20 sm:px-6">
					<div className="mb-8 text-center">
						<h2 className="text-3xl font-semibold tracking-tight text-neutral-950">Baixe o app</h2>
						<p className="mt-2 text-neutral-600">Baixou, instalou, entrou com seu e-mail e senha. Pronto.</p>
					</div>
					<DesktopDownloadCards downloads={downloads} suggested={suggested} armLinux={armLinux} />
				</section>
			</main>

			<footer className="border-t border-neutral-200">
				<div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-xs text-neutral-500 sm:px-6">
					<span>{appName} · Luwei Software House</span>
					<span className="flex items-center gap-1.5"><HardDrive className="h-3.5 w-3.5" /> Dados no servidor da Luwei</span>
				</div>
			</footer>
		</div>
	);
}
