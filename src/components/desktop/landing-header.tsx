import Link from "next/link";
import { LogIn } from "@/components/icons";

export function LandingHeader({ appName, iconSrc }: { appName: string; iconSrc: string }) {
	return (
		<header className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4 sm:px-6">
			<Link href="/" className="flex items-center gap-2.5" aria-label={`${appName}, início`}>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img src={iconSrc} width={32} height={32} alt="" className="rounded-lg" />
				<span className="text-base font-semibold tracking-tight text-neutral-900">{appName}</span>
			</Link>
			<nav className="flex items-center gap-2">
				<Link href="/download" className="hidden rounded-full px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-100 sm:inline-flex">
					Baixar app
				</Link>
				<Link href="/login" className="inline-flex items-center gap-2 rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white">
					<LogIn className="h-4 w-4" />
					Entrar
				</Link>
			</nav>
		</header>
	);
}
