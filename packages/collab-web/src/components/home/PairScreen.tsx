import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import { type Machine, pairMachine } from "../../lib/machines";
import { errorText } from "../panels/use-query";

/** "Chrome on Android": what the host lists this browser as unless the user names it. */
function browserName(agent: string): string {
	const browser = /Edg/.test(agent)
		? "Edge"
		: /Firefox|FxiOS/.test(agent)
			? "Firefox"
			: /Chrome|CriOS/.test(agent)
				? "Chrome"
				: "Safari";
	const system = ["Android", "iPhone", "iPad", "Windows", "Mac", "Linux"].find(name => agent.includes(name));
	return system ? `${browser} on ${system}` : browser;
}

/** Pairing takes a click, so a link preview or a second glance does not use the link up. */
export function PairScreen({
	link,
	onPaired,
	onCancel,
}: {
	link: string;
	onPaired(machine: Machine): void;
	onCancel(): void;
}): ReactNode {
	const [name, setName] = useState(() => browserName(navigator.userAgent));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async (event: FormEvent): Promise<void> => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			onPaired(await pairMachine(link, name.trim()));
		} catch (failure) {
			setError(errorText(failure));
			setBusy(false);
		}
	};
	return (
		<form className="sh-connect-card" onSubmit={event => void submit(event)}>
			<div className="sh-connect-head">
				<h1 className="sh-connect-title">Pair this browser</h1>
				<p className="sh-connect-sub">
					It will list and control every omp session on the machine that showed this link, until you revoke it
					there with <code>/collab unpair</code>.
				</p>
			</div>
			<label className="sh-field">
				<span className="sh-field-label">Name of this device</span>
				<input
					className="sh-input"
					value={name}
					onChange={event => setName(event.target.value)}
					maxLength={60}
					autoComplete="off"
				/>
			</label>
			{error && (
				<div className="sh-connect-error" role="alert">
					{error}
				</div>
			)}
			<button className="sh-btn sh-btn-primary sh-connect-submit" type="submit" disabled={busy}>
				{busy ? "Pairing…" : "Pair"}
			</button>
			<button className="sh-btn" type="button" onClick={onCancel}>
				Not now
			</button>
		</form>
	);
}
