import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { shortenPath } from "../../lib/format";
import { matchesWords, Panel, PanelStatus, SearchField } from "./Panel";
import { useQuery } from "./use-query";

const WHEN = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function SessionsPanel({ client, onClose }: { client: GuestClient; onClose(): void }): ReactNode {
	const [query, setQuery] = useState("");
	const [all, setAll] = useState(false);
	const { data, error } = useQuery(client, "sessions", { all }, all);
	const shown = useMemo(
		() =>
			data?.sessions.filter(session =>
				matchesWords(`${session.title} ${session.lastPrompt ?? ""} ${session.cwd} ${session.id}`, query),
			),
		[data, query],
	);
	const run = (command: string): void => {
		client.sendCommand(command);
		onClose();
	};
	return (
		<Panel
			title="Sessions"
			onClose={onClose}
			tools={
				<>
					<SearchField value={query} placeholder="Search sessions" onChange={setQuery} />
					<div className="pn-tool-row">
						<label className="pn-check">
							<input type="checkbox" checked={all} onChange={event => setAll(event.target.checked)} />
							All folders
						</label>
						<button type="button" className="sh-btn" onClick={() => run("/new")}>
							<Plus size={14} /> New session
						</button>
					</div>
				</>
			}
		>
			{!shown ? (
				<PanelStatus error={error} />
			) : shown.length === 0 ? (
				<PanelStatus error={error} empty="No sessions found." />
			) : (
				shown.map(session => (
					<button
						key={session.id}
						type="button"
						className="pn-row pn-row-stack"
						aria-current={session.current || undefined}
						onClick={() => (session.current ? onClose() : run(`/resume ${session.id}`))}
					>
						<span className="pn-row-main">{session.title}</span>
						<span className="pn-row-sub">
							{session.current ? "open now" : WHEN.format(session.modified)}
							{all && session.cwd && ` · ${shortenPath(session.cwd)}`}
							{session.lastPrompt && ` · ${session.lastPrompt}`}
						</span>
					</button>
				))
			)}
		</Panel>
	);
}
