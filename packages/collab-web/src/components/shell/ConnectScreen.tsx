import { ArrowRight, Lock } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useState } from "react";
import type { Machine } from "../../lib/machines";
import { MachineCard } from "../home/MachineCard";
import { PairScreen } from "../home/PairScreen";
import { OmpMark } from "./OmpMark";
import { ThemeToggle } from "./ThemeToggle";

export interface ConnectScreenProps {
	defaultName: string;
	error: string | null;
	onConnect(link: string, name: string): void;
	/** A pairing link to confirm. */
	pairing: string | null;
	onPaired(machine: Machine): void;
	onPairingCancelled(): void;
	machines: readonly Machine[];
	/** The session a notification asked for. */
	wanted: { machineId: string; instanceId: string } | null;
	onOpen(machine: Machine, link: string, instanceId: string): void;
	onForget(machine: Machine): void;
}

export function ConnectScreen({
	defaultName,
	error,
	onConnect,
	pairing,
	onPaired,
	onPairingCancelled,
	machines,
	wanted,
	onOpen,
	onForget,
}: ConnectScreenProps): ReactNode {
	const [link, setLink] = useState("");
	const [name, setName] = useState(defaultName);
	const [localError, setLocalError] = useState<string | null>(null);

	const submit = (e: FormEvent<HTMLFormElement>): void => {
		e.preventDefault();
		const trimmed = link.trim();
		if (!trimmed) {
			setLocalError("Paste a join link first.");
			return;
		}
		setLocalError(null);
		onConnect(trimmed, name.trim() || "guest");
	};

	const shown = localError ?? error;
	const paired = machines.length > 0;

	const joinForm = (
		<form className="sh-connect-card" onSubmit={submit}>
			<div className="sh-connect-head">
				<h1 className="sh-connect-title">Join a live session</h1>
				<p className="sh-connect-sub">
					Watch an omp agent work in real time — transcript, tool calls and subagents — and prompt it from here.
				</p>
			</div>
			<label className="sh-field">
				<span className="sh-field-label">Join link</span>
				<input
					className="sh-input sh-input-mono"
					type="text"
					value={link}
					onChange={e => setLink(e.target.value)}
					placeholder="https://…/#…"
					spellCheck={false}
					autoComplete="off"
					autoFocus={!paired}
				/>
				<span className="sh-field-hint">
					Run <code>/collab</code> in an omp session for a link to it, or <code>/collab pair</code> once to have
					all of them here.
				</span>
			</label>
			<label className="sh-field">
				<span className="sh-field-label">Display name</span>
				<input
					className="sh-input"
					type="text"
					value={name}
					onChange={e => setName(e.target.value)}
					placeholder="guest"
					spellCheck={false}
					autoComplete="off"
					maxLength={32}
				/>
			</label>
			{shown && <div className="sh-connect-error">{shown}</div>}
			<button className="sh-btn sh-btn-primary sh-connect-submit" type="submit">
				Connect <ArrowRight size={14} />
			</button>
			<div className="sh-connect-foot">
				<Lock size={12} />
				End-to-end encrypted. The room key stays in the link and never reaches the relay.
			</div>
		</form>
	);

	return (
		<div className="sh-connect">
			<div className="sh-ambient" />
			<div className="sh-connect-top">
				<div className="sh-brand">
					<OmpMark />
					<span>omp</span>
					<span className="sh-brand-slash">/</span>
					<span className="sh-brand-app">collab</span>
				</div>
				<ThemeToggle />
			</div>
			{pairing ? (
				<PairScreen key={pairing} link={pairing} onPaired={onPaired} onCancel={onPairingCancelled} />
			) : paired ? (
				<div className="hm-page">
					{machines.map(machine => (
						<MachineCard
							key={machine.id}
							machine={machine}
							wanted={wanted?.machineId === machine.id ? wanted.instanceId : null}
							onOpen={(sessionLink, instanceId) => onOpen(machine, sessionLink, instanceId)}
							onForget={() => onForget(machine)}
						/>
					))}
					<details className="hm-join" open={shown !== null || undefined}>
						<summary>Join with a link</summary>
						{joinForm}
					</details>
				</div>
			) : (
				joinForm
			)}
		</div>
	);
}
