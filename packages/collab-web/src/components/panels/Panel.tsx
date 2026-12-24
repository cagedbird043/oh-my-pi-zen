import { LoaderCircle, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import "./panels.css";

export interface PanelProps {
	title: string;
	/** Search field and similar controls that stay in place above the scrolling body. */
	tools?: ReactNode;
	footer?: ReactNode;
	onClose(): void;
	children: ReactNode;
}

/** A side sheet over the session; a native modal dialog, so Escape, focus and the page behind it are handled. */
export function Panel({ title, tools, footer, onClose, children }: PanelProps): ReactNode {
	const ref = useRef<HTMLDialogElement | null>(null);
	useEffect(() => {
		const dialog = ref.current;
		if (!dialog || dialog.open) return;
		dialog.showModal();
		// On a touch screen focus would open the keyboard over the list.
		if (window.matchMedia("(pointer: fine)").matches)
			dialog.querySelector<HTMLElement>(".pn-foot textarea, .pn-search")?.focus();
	}, []);
	return (
		<dialog
			ref={ref}
			className="pn-panel"
			aria-label={title}
			onClose={onClose}
			onClick={event => {
				// The dialog's own box is covered by its content; a click on it is on the backdrop.
				if (event.target === event.currentTarget) event.currentTarget.close();
			}}
		>
			<div className="pn-box">
				<header className="pn-head">
					<h2>{title}</h2>
					<button
						type="button"
						className="sh-btn sh-btn-icon"
						onClick={() => ref.current?.close()}
						aria-label="close"
					>
						<X size={16} />
					</button>
				</header>
				{tools && <div className="pn-tools">{tools}</div>}
				<div className="pn-body">{children}</div>
				{footer && <footer className="pn-foot">{footer}</footer>}
			</div>
		</dialog>
	);
}

export function PanelStatus({ error, empty }: { error: string | null; empty?: string }): ReactNode {
	if (error)
		return (
			<div className="pn-status pn-error" role="alert">
				{error}
			</div>
		);
	if (empty) return <div className="pn-status">{empty}</div>;
	return (
		<div className="pn-status" role="status">
			<LoaderCircle size={15} className="sh-run-spin" /> Loading…
		</div>
	);
}

export function SearchField({
	value,
	placeholder,
	onChange,
}: {
	value: string;
	placeholder: string;
	onChange(value: string): void;
}): ReactNode {
	return (
		<input
			type="search"
			className="pn-search"
			value={value}
			placeholder={placeholder}
			aria-label={placeholder}
			onChange={event => onChange(event.target.value)}
			spellCheck={false}
		/>
	);
}

/** Whether every word of `query` occurs in `text`. */
export function matchesWords(text: string, query: string): boolean {
	const haystack = text.toLowerCase();
	return query
		.toLowerCase()
		.split(/\s+/)
		.every(word => haystack.includes(word));
}
