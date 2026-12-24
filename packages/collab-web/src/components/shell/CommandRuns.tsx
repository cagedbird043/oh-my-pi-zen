import { Check, CircleAlert, LoaderCircle, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import { memo, useLayoutEffect, useRef } from "react";
import type { CommandRun, GuestClient } from "../../lib/client";
import { Markdown } from "../transcript/Markdown";
import "./commands.css";

const STATUS_ICON: Record<CommandRun["status"], ReactNode> = {
	running: <LoaderCircle size={13} className="sh-run-spin" />,
	done: <Check size={13} />,
	warned: <TriangleAlert size={13} />,
	failed: <CircleAlert size={13} />,
};

/** Output of commands this browser ran; other participants and the model never see it. */
export const CommandRuns = memo(function CommandRuns({
	client,
	runs,
}: {
	client: GuestClient;
	runs: readonly CommandRun[];
}): ReactNode {
	const listRef = useRef<HTMLDivElement | null>(null);
	// The newest result sits next to the composer; older ones scroll away above it.
	useLayoutEffect(() => {
		const list = listRef.current;
		if (list) list.scrollTop = list.scrollHeight;
	}, [runs]);
	if (runs.length === 0) return null;
	return (
		<div className="sh-runs" aria-live="polite" ref={listRef}>
			{runs.map(run => (
				<section key={run.reqId} className={`sh-run sh-run-${run.status}`}>
					<header className="sh-run-head">
						{STATUS_ICON[run.status]}
						<code className="sh-run-text">{run.text}</code>
						<button
							type="button"
							className="sh-run-close"
							onClick={() => client.dismissCommand(run.reqId)}
							title="dismiss"
							aria-label={`dismiss ${run.text}`}
						>
							<X size={13} />
						</button>
					</header>
					{run.output && (
						<div className="sh-run-body">
							<Markdown text={run.output} />
						</div>
					)}
					{run.error && <div className="sh-run-error">{run.error}</div>}
				</section>
			))}
		</div>
	);
});
