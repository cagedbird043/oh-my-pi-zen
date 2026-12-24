import {
	Cpu,
	FoldVertical,
	GitBranch,
	History,
	LogOut,
	Menu,
	MessageCircleQuestion,
	Plus,
	Settings,
	Users,
} from "lucide-react";
import type { ReactNode } from "react";
import { useRef } from "react";
import type { GuestClient } from "../../lib/client";
import { loadMachines } from "../../lib/machines";
import type { OpenPanel, PanelKind } from "../../lib/panels";

const PANELS: readonly { kind: PanelKind; label: string; icon: ReactNode }[] = [
	{ kind: "sessions", label: "Sessions", icon: <History size={15} /> },
	{ kind: "tree", label: "History and branches", icon: <GitBranch size={15} /> },
	{ kind: "btw", label: "Side question", icon: <MessageCircleQuestion size={15} /> },
	{ kind: "model", label: "Model and effort", icon: <Cpu size={15} /> },
	{ kind: "settings", label: "Host settings", icon: <Settings size={15} /> },
];

/** Everything the session offers, in one menu that also fits a phone. */
export function SessionMenu({
	client,
	canCommand,
	onOpen,
	onToggleRail,
	onLeave,
}: {
	client: GuestClient;
	/** This guest may run host commands; otherwise only its own view is on offer. */
	canCommand: boolean;
	onOpen(panel: OpenPanel): void;
	onToggleRail(): void;
	onLeave(): void;
}): ReactNode {
	const ref = useRef<HTMLDivElement | null>(null);
	const item = (label: string, icon: ReactNode, action: () => void): ReactNode => (
		<button
			key={label}
			type="button"
			onClick={() => {
				ref.current?.hidePopover();
				action();
			}}
		>
			{icon}
			{label}
		</button>
	);
	return (
		<>
			<button
				type="button"
				className="sh-btn sh-btn-icon"
				popoverTarget="sh-session-menu"
				title="session menu"
				aria-label="session menu"
			>
				<Menu size={16} />
			</button>
			<div ref={ref} id="sh-session-menu" className="sh-menu" popover="auto">
				{canCommand && (
					<>
						{item("New session", <Plus size={15} />, () => client.sendCommand("/new"))}
						{PANELS.map(({ kind, label, icon }) => item(label, icon, () => onOpen({ kind })))}
						{item("Compact context", <FoldVertical size={15} />, () => client.sendCommand("/compact"))}
						<hr />
					</>
				)}
				{item("Agents", <Users size={15} />, onToggleRail)}
				{item(loadMachines().length > 0 ? "All sessions" : "Leave", <LogOut size={15} />, onLeave)}
			</div>
		</>
	);
}
