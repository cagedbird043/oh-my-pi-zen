import type { SessionHeader, SessionState } from "@oh-my-pi/pi-wire";
import { PanelRight } from "lucide-react";
import type { ReactNode } from "react";
import { memo } from "react";
import type { ConnectionPhase, GuestClient } from "../../lib/client";
import { fmtPercent, shortenPath } from "../../lib/format";
import type { OpenPanel } from "../../lib/panels";
import { OmpMark } from "./OmpMark";
import { SessionMenu } from "./SessionMenu";
import { ThemeToggle } from "./ThemeToggle";

const PHASE_LABEL: Record<ConnectionPhase, string> = {
	connecting: "Connecting",
	waiting: "Joining",
	live: "Live",
	reconnecting: "Reconnecting",
	ended: "Ended",
};

export interface HeaderBarProps {
	client: GuestClient;
	/** This guest may change the host's model, session and settings. */
	panels: boolean;
	onOpenPanel(panel: OpenPanel): void;
	header: SessionHeader | null;
	state: SessionState | null;
	phase: ConnectionPhase;
	readOnly: boolean;
	subCount: number;
	railOpen: boolean;
	onToggleRail(): void;
	onLeave(): void;
}

/** Memoized on its snapshot fields, so streaming frames that leave them untouched skip it. */
export const HeaderBar = memo(function HeaderBar({
	client,
	panels,
	onOpenPanel,
	header,
	state,
	phase,
	readOnly,
	subCount,
	railOpen,
	onToggleRail,
	onLeave,
}: HeaderBarProps): ReactNode {
	const title = state?.sessionName ?? header?.title ?? "session";
	const usage = state?.contextUsage;
	let pct: number | null = null;
	if (usage) {
		pct =
			usage.percent ??
			(usage.tokens != null && usage.contextWindow !== null && usage.contextWindow > 0
				? (usage.tokens / usage.contextWindow) * 100
				: null);
	}

	return (
		<header className="sh-header">
			<div className="sh-header-left">
				<span className="sh-brand" aria-label="omp collab">
					<OmpMark />
					<span className="sh-brand-slash">/</span>
				</span>
				<span className="sh-title" title={title}>
					{title}
				</span>
				{state?.cwd && (
					<span className="sh-cwd" title={state.cwd}>
						{shortenPath(state.cwd)}
					</span>
				)}
			</div>
			<div className="sh-header-right">
				<span className={`sh-status sh-status-${phase}`} title={`connection: ${phase}`}>
					<span className={`sh-dot sh-dot-${phase}`} />
					{PHASE_LABEL[phase]}
				</span>
				{readOnly && (
					<span className="sh-chip" title="you joined with a read-only link — watching only">
						read-only
					</span>
				)}
				{state?.model && (
					<button
						type="button"
						className="sh-chip sh-chip-meta"
						disabled={!panels}
						onClick={() => onOpenPanel({ kind: "model" })}
						title={panels ? "switch model or reasoning effort" : "model"}
					>
						{state.model.name}
						{state.thinkingLevel && <span className="sh-chip-effort">{state.thinkingLevel}</span>}
					</button>
				)}
				{pct != null && (
					<button
						type="button"
						className={pct > 80 ? "sh-gauge sh-gauge-warn" : "sh-gauge"}
						disabled={!panels || state?.isCompacting}
						onClick={() => client.sendCommand("/compact")}
						title={`context · ${fmtPercent(pct)}${panels ? " · click to compact" : ""}`}
					>
						<span className="sh-gauge-track">
							<span className="sh-gauge-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
						</span>
						<span className="sh-gauge-pct">{state?.isCompacting ? "compacting…" : fmtPercent(pct)}</span>
					</button>
				)}
				{state && state.participants.length > 0 && (
					<span className="sh-avatars">
						{state.participants.map((p, i) => (
							<span
								key={`${p.name}:${i}`}
								className={p.role === "host" ? "sh-avatar sh-avatar-host" : "sh-avatar"}
								title={`${p.name} · ${p.role}${p.readOnly ? " · view-only" : ""}`}
							>
								{(p.name[0] ?? "?").toUpperCase()}
							</span>
						))}
					</span>
				)}
				<ThemeToggle />
				<button
					type="button"
					className={
						railOpen ? "sh-btn sh-btn-icon sh-btn-on sh-rail-toggle" : "sh-btn sh-btn-icon sh-rail-toggle"
					}
					onClick={onToggleRail}
					title={railOpen ? "hide agents" : "show agents"}
				>
					<PanelRight size={14} />
					{subCount > 0 && <span className="sh-badge">{subCount}</span>}
				</button>
				<SessionMenu
					client={client}
					canCommand={panels}
					onOpen={onOpenPanel}
					onToggleRail={onToggleRail}
					onLeave={onLeave}
				/>
			</div>
		</header>
	);
});
