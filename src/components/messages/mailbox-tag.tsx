import clsx from "clsx";
import { getAvatarColorStyle } from "@/lib/avatar-colors";

/** The receiving mailbox of a row in the unified view, coloured by its name so the eye can group them. */
export function MailboxTag({ label, className }: { label: string; className?: string }) {
	return (
		<span
			className={clsx("inline-block max-w-[9rem] truncate rounded-md px-1.5 py-px align-middle text-[11px] font-medium leading-4", className)}
			style={getAvatarColorStyle(label.split("@").pop() ?? label)}
			title={label}
		>
			{label}
		</span>
	);
}
