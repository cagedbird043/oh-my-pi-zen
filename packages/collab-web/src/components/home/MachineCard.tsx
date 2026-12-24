import type { CollabDeviceSession } from "@oh-my-pi/pi-wire";
import { LoaderCircle, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { type Machine, MachineClient } from "../../lib/machines";
import { subscribePush, unsubscribePush } from "../../lib/push";
import { errorText } from "../panels/use-query";
import "../panels/panels.css";
import "./home.css";

const INPUT_LABEL = { approval: "Needs approval", ask: "Has a question", dialog: "Needs an answer" } as const;

function sessionState({ input, busy }: CollabDeviceSession): { label: string; tone: "wait" | "busy" | "idle" } {
	if (input) return { label: INPUT_LABEL[input], tone: "wait" };
	return busy ? { label: "Working", tone: "busy" } : { label: "Idle", tone: "idle" };
}

const TONE_ORDER = { wait: 0, busy: 1, idle: 2 } as const;

/** Those waiting for the reader first, then those at work, each group newest first. */
export function sortSessions(sessions: readonly CollabDeviceSession[]): CollabDeviceSession[] {
	return sessions.toSorted(
		(a, b) => TONE_ORDER[sessionState(a).tone] - TONE_ORDER[sessionState(b).tone] || b.startedAt - a.startedAt,
	);
}

export interface MachineCardProps {
	machine: Machine;
	/** A session a notification asked for: opened as soon as the machine lists it. */
	wanted: string | null;
	onOpen(link: string, instanceId: string): void;
	/** The pairing is over, here or on the machine. */
	onForget(): void;
}

export function MachineCard({ machine, wanted, onOpen, onForget }: MachineCardProps): ReactNode {
	const [client] = useState(() => new MachineClient(machine));
	const { status, name, sessions, pushKey, push, unpaired } = useSyncExternalStore(
		client.subscribe,
		client.getSnapshot,
	);
	const [opening, setOpening] = useState<string | null>(null);
	const [pushing, setPushing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const switchId = useId();
	const sorted = useMemo(() => sortSessions(sessions), [sessions]);

	useEffect(() => {
		client.connect();
		const wake = (): void => {
			if (document.visibilityState === "visible") client.wake();
		};
		document.addEventListener("visibilitychange", wake);
		return () => {
			document.removeEventListener("visibilitychange", wake);
			client.close();
		};
	}, [client]);

	const open = async (instanceId: string): Promise<void> => {
		setError(null);
		setOpening(instanceId);
		try {
			onOpen(await client.open(instanceId), instanceId);
		} catch (failure) {
			setError(errorText(failure));
			setOpening(null);
		}
	};

	useEffect(() => {
		if (!wanted || status !== "online" || opening) return;
		if (sessions.some(({ instanceId }) => instanceId === wanted)) void open(wanted);
		else setError("The session from the notification is no longer running.");
	}, [wanted, status]);

	const forget = (): void => {
		void unsubscribePush(machine.id);
		onForget();
	};
	useEffect(() => {
		if (unpaired) forget();
	}, [unpaired]);

	const switchPush = async (on: boolean): Promise<void> => {
		if (!pushKey) return;
		setError(null);
		setPushing(true);
		try {
			if (on) await client.setPush(await subscribePush(machine.id, pushKey));
			else {
				await client.setPush(null);
				await unsubscribePush(machine.id);
			}
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setPushing(false);
		}
	};

	return (
		<section className="hm-machine" aria-label={name}>
			<header className="hm-machine-head">
				<span className="hm-dot" data-status={status} />
				<h2>{name}</h2>
				<button
					type="button"
					className="sh-btn sh-btn-icon"
					title="forget this machine"
					aria-label="forget this machine"
					onClick={() => {
						if (window.confirm(`Forget ${name}? This browser loses its access until you pair it again.`))
							void client.forget().then(forget);
					}}
				>
					<Trash2 size={15} />
				</button>
			</header>
			{sorted.map(session => {
				const { label, tone } = sessionState(session);
				return (
					<button
						key={session.instanceId}
						type="button"
						className="pn-row pn-row-stack"
						disabled={opening !== null}
						onClick={() => void open(session.instanceId)}
					>
						<span className="pn-row-main">{session.title}</span>
						<span className="pn-row-sub">
							<span className="hm-state" data-tone={tone}>
								{opening === session.instanceId ? "Opening…" : label}
							</span>
							{session.access === "view" && " · read-only"}
							{` · ${session.cwd}`}
						</span>
					</button>
				);
			})}
			{status === "connecting" && (
				<div className="pn-status" role="status">
					<LoaderCircle size={15} className="sh-run-spin" /> Connecting…
				</div>
			)}
			{status === "offline" && (
				<div className="pn-status">Not reachable: no omp runs there, or the machine is off. Still trying.</div>
			)}
			{status === "online" && sorted.length === 0 && <div className="pn-status">No shared session is running.</div>}
			{error && (
				<div className="pn-error" role="alert">
					{error}
				</div>
			)}
			{status === "online" && (
				<div className="hm-push">
					<label htmlFor={switchId}>
						Notify me when a session finishes or needs an answer{pushing && " — setting up…"}
					</label>
					<input
						id={switchId}
						type="checkbox"
						role="switch"
						className="pn-switch"
						checked={push}
						disabled={pushing}
						onChange={event => void switchPush(event.target.checked)}
					/>
				</div>
			)}
		</section>
	);
}
