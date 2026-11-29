import clsx from "clsx";
import type { CSSProperties } from "react";
import { getAvatarColorStyle } from "@/lib/avatar-colors";

/**
 * The receiving mailbox of a row in the unified view, coloured by its name so the eye can group them.
 * Light theme: the pastel with dark text. Dark theme: a faint wash of the same hue with light text,
 * so the tag does not glare on the dark list.
 */
export function MailboxTag({ label, className }: { label: string; className?: string }) {
	const { backgroundColor } = getAvatarColorStyle(label.split("@").pop() ?? label);
	return (
		<span
			className={clsx(
				"inline-block max-w-[9rem] truncate rounded-md px-1.5 py-px align-middle text-[11px] font-medium leading-4",
				"bg-[var(--tag)] text-[#202124] dark:bg-[color-mix(in_srgb,var(--tag)_18%,transparent)] dark:text-[var(--tag)]",
				className,
			)}
			style={{ "--tag": backgroundColor } as CSSProperties}
			title={label}
		>
			{label}
		</span>
	);
}
