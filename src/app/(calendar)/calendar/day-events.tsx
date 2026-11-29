"use client";

import { Fragment, memo, useMemo } from "react";
import type { DragEvent, PointerEvent as ReactPointerEvent } from "react";
import clsx from "clsx";
import { useLanguage } from "@/components/language-provider";
import { normalizeCalendarColor } from "@/lib/calendar/colors";
import { addDays, CALENDAR_MIN_EVENT_HEIGHT, dateKey, EVENT_COLOR_CLASSES, eventPosition, formatEventRange, isPendingInvite, PAST_EVENT_COLOR_CLASSES, PENDING_EVENT_CLASSES } from "./utils";
import type { CalendarEvent, EventResizeEdge } from "./types";
import type { DayEventsProps } from "./day-events-types";

// Memoized so pointer-move / drag-over preview updates in the page do not
// recompute positions (timezone math) and re-render every event block.
function DayEventsImpl({ day, events, currentTime, busy, activeEventId, onEdit, onDragStart, onDragEnd, onResizeStart, onResizeMove, onResizeEnd, onResizeCancel }: DayEventsProps) {
	const { t } = useLanguage();
	const nextDay = useMemo(() => addDays(day, 1), [day]);
	const items = useMemo(() => events.flatMap((event) => {
		if (!(new Date(event.startsAt) < nextDay && new Date(event.endsAt) > day)) return [];
		const position = eventPosition(event, day);
		if (!position) return [];
		return [{
			event,
			position,
			color: normalizeCalendarColor(event.color),
			range: formatEventRange(event),
			canResizeStart: dateKey(new Date(event.startsAt)) === dateKey(day),
			canResizeEnd: new Date(event.endsAt).getTime() <= nextDay.getTime(),
		}];
	}), [events, day, nextDay]);
	// Short events are drawn at a readable minimum, but never over the next event's start: a block
	// grows only into free space, so neighbours keep their text and their resize handles.
	const heights = useMemo(() => {
		const tops = items.map((item) => item.position.top).sort((a, b) => a - b);
		return items.map(({ position }) => {
			const next = tops.find((top) => top > position.top);
			const room = next === undefined ? CALENDAR_MIN_EVENT_HEIGHT : next - position.top;
			return Math.max(position.height, Math.min(CALENDAR_MIN_EVENT_HEIGHT, room));
		});
	}, [items]);

	return (
		<>
			{items.map(({ event, position, color, range, canResizeStart, canResizeEnd }, index) => {
				const isPastEvent = new Date(event.endsAt).getTime() <= currentTime;
				const edges = (["start", "end"] as const).filter((edge) => edge === "start" ? canResizeStart : canResizeEnd);
				// Keep the grab zone inside the event so it never steals clicks from neighbours.
				const height = heights[index];
				const compact = height < 40;
				const handleHeight = Math.max(4, Math.min(10, height / 3));
				return (
					<Fragment key={event.id}>
						<button type="button" draggable={!busy && !isPendingInvite(event)} onClick={() => onEdit(event)}
							onDragStart={(dragEvent: DragEvent<HTMLButtonElement>) => onDragStart(dragEvent, event)}
							onDragEnd={onDragEnd}
							title={`${event.title} · ${range}`}
							className={`absolute left-1 right-1 z-10 flex cursor-move overflow-hidden rounded-md pr-2 pl-3 text-left shadow-sm ring-1 ring-black/5 hover:brightness-95 ${compact ? "flex-row items-center gap-1.5" : "flex-col items-start justify-start py-1.5"} ${isPendingInvite(event) ? PENDING_EVENT_CLASSES : isPastEvent ? PAST_EVENT_COLOR_CLASSES[color] : EVENT_COLOR_CLASSES[color]} ${activeEventId === event.id ? "opacity-40" : ""}`}
							style={{ top: position.top, height }}>
							<span className="absolute inset-y-1 left-1 block w-[3px] rounded-full bg-current opacity-60" />
							<span className={`block min-w-0 truncate text-[12px] font-semibold leading-4 ${compact ? "shrink" : "w-full"}`}>{event.title}</span>
							<span className={`block shrink-0 truncate text-[11px] leading-4 opacity-75 ${compact ? "" : "w-full"}`}>{compact ? range.split(" – ")[0] : range}</span>
						</button>
						{!isPendingInvite(event) && edges.map((edge: EventResizeEdge) => (
							<button key={edge} type="button" draggable={false}
								aria-label={t(edge === "start" ? "calendar.resizeEdge.start" : "calendar.resizeEdge.end", { title: event.title })}
								onPointerDown={(pointerEvent: ReactPointerEvent<HTMLButtonElement>) => onResizeStart(pointerEvent, event, day, edge)}
								onPointerMove={onResizeMove}
								onPointerUp={onResizeEnd}
								onPointerCancel={onResizeCancel}
								onClick={(clickEvent) => clickEvent.stopPropagation()}
								className={clsx("absolute left-1 right-1 z-20 cursor-ns-resize touch-none bg-transparent focus-visible:outline-2 focus-visible:outline-blue-500")}
								style={{ height: handleHeight, top: edge === "start" ? position.top : position.top + height - handleHeight }} />
						))}
					</Fragment>
				);
			})}
		</>
	);
}

export const DayEvents = memo(DayEventsImpl);
export type { CalendarEvent };
