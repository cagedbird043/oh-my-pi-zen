import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";
import type { SlashCompletion } from "../../lib/slash-complete";
import "./commands.css";

export const SLASH_LIST_ID = "sh-slash-list";

export interface SlashPaletteProps {
	items: readonly SlashCompletion[];
	active: number;
	onPick(item: SlashCompletion): void;
}

/** Completion list above the composer; the textarea keeps focus and drives it by keyboard. */
export function SlashPalette({ items, active, onPick }: SlashPaletteProps): ReactNode {
	const activeRef = useRef<HTMLDivElement | null>(null);
	useLayoutEffect(() => {
		activeRef.current?.scrollIntoView({ block: "nearest" });
	}, [active, items]);
	return (
		<div className="sh-slash" id={SLASH_LIST_ID} role="listbox" aria-label="Commands">
			{items.map((item, index) => (
				<div
					key={item.insert}
					id={`${SLASH_LIST_ID}-${index}`}
					ref={index === active ? activeRef : undefined}
					role="option"
					aria-selected={index === active}
					className="sh-slash-row"
					// Keep the textarea focused, so a phone's keyboard stays open.
					onPointerDown={event => event.preventDefault()}
					onClick={() => onPick(item)}
				>
					<span className="sh-slash-name">
						{item.label}
						{item.hint && <span className="sh-slash-hint"> {item.hint}</span>}
					</span>
					{item.description && <span className="sh-slash-desc">{item.description}</span>}
					{item.source && <span className="sh-slash-source">{item.source}</span>}
				</div>
			))}
		</div>
	);
}
