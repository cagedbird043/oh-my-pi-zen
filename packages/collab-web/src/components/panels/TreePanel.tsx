import type { ImageContent } from "@oh-my-pi/pi-wire";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { matchesWords, Panel, PanelStatus, SearchField } from "./Panel";
import { errorText, useQuery } from "./use-query";

/** Deeper forks stop indenting, so their text keeps room on a phone. */
const MAX_INDENT = 6;

export function TreePanel({
	client,
	onDraft,
	onClose,
}: {
	client: GuestClient;
	/** A rewound request, back as the draft it was. */
	onDraft(text: string, images: readonly ImageContent[]): void;
	onClose(): void;
}): ReactNode {
	const [query, setQuery] = useState("");
	const [requestsOnly, setRequestsOnly] = useState(false);
	const [moving, setMoving] = useState<string | null>(null);
	const [failure, setFailure] = useState<string | null>(null);
	const { data, error } = useQuery(client, "tree", {});
	const endRef = useRef<HTMLButtonElement | null>(null);
	const rows = useMemo(
		() => data?.rows.filter(row => (!requestsOnly || row.kind === "user") && matchesWords(row.text, query)),
		[data, requestsOnly, query],
	);
	const last = rows?.findLast(row => row.active)?.id;
	useEffect(() => {
		if (data) endRef.current?.scrollIntoView({ block: "center" });
	}, [data]);

	const move = async (entryId: string): Promise<void> => {
		setMoving(entryId);
		setFailure(null);
		try {
			const { draft, images } = await client.query("rewind", { entryId });
			if (draft || images.length > 0) onDraft(draft, images);
			onClose();
		} catch (moveError) {
			setFailure(errorText(moveError));
			setMoving(null);
		}
	};

	return (
		<Panel
			title="History"
			onClose={onClose}
			tools={
				<>
					<SearchField value={query} placeholder="Search history" onChange={setQuery} />
					<div className="pn-tool-row">
						<label className="pn-check">
							<input
								type="checkbox"
								checked={requestsOnly}
								onChange={event => setRequestsOnly(event.target.checked)}
							/>
							My requests only
						</label>
						<span className="pn-note">Pick a row to continue from there. Nothing is deleted.</span>
					</div>
					{failure && (
						<div className="pn-error" role="alert">
							{failure}
						</div>
					)}
				</>
			}
		>
			{!rows ? (
				<PanelStatus error={error} />
			) : rows.length === 0 ? (
				<PanelStatus error={error} empty="Nothing here yet." />
			) : (
				<>
					{data!.omitted > 0 && <div className="pn-status">{data!.omitted} older rows are not shown.</div>}
					{rows.map(row => (
						<button
							key={row.id}
							ref={row.id === last ? endRef : undefined}
							type="button"
							className={`pn-row pn-tree pn-tree-${row.kind}${row.active ? " pn-tree-active" : ""}`}
							style={{ paddingLeft: 12 + Math.min(row.depth, MAX_INDENT) * 16 }}
							disabled={moving !== null}
							onClick={() => void move(row.id)}
						>
							<span className="pn-tree-who">
								{row.kind === "user" ? "You" : row.kind === "summary" ? "Σ" : "Agent"}
							</span>
							<span className="pn-tree-text">{row.text}</span>
							{row.label && <span className="pn-tree-label">{row.label}</span>}
						</button>
					))}
				</>
			)}
		</Panel>
	);
}
