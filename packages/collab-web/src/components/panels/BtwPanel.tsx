import { SendHorizontal, Square } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { shouldSubmitOnEnter } from "../shell/Composer";
import { Markdown, StreamingMarkdown } from "../transcript/Markdown";
import { Panel } from "./Panel";
import { errorText } from "./use-query";

interface Turn {
	question: string;
	answer: string;
	error?: string;
	running: boolean;
}

export function BtwPanel({
	client,
	question: first,
	onClose,
}: {
	client: GuestClient;
	question?: string;
	onClose(): void;
}): ReactNode {
	const [turns, setTurns] = useState<readonly Turn[]>([]);
	const [draft, setDraft] = useState("");
	const threadRef = useRef(crypto.randomUUID());
	const abortRef = useRef<AbortController | null>(null);
	const askedFirst = useRef(false);
	const endRef = useRef<HTMLDivElement | null>(null);
	const running = turns.at(-1)?.running === true;

	const ask = useCallback(
		async (question: string, earlier: readonly Turn[]): Promise<void> => {
			const abort = new AbortController();
			abortRef.current = abort;
			setTurns([...earlier, { question, answer: "", running: true }]);
			const update = (change: (turn: Turn) => Turn): void =>
				setTurns(current => current.map((turn, index) => (index === earlier.length ? change(turn) : turn)));
			const history = earlier
				.filter(turn => turn.answer && !turn.error)
				.map(turn => ({ question: turn.question, answer: turn.answer }));
			try {
				const { answer } = await client.query(
					"btw",
					{ thread: threadRef.current, question, history },
					{
						signal: abort.signal,
						onDelta: text => update(turn => ({ ...turn, answer: turn.answer + text })),
					},
				);
				update(turn => ({ ...turn, answer, running: false }));
			} catch (error) {
				// A failed turn may have left the provider's side thread in an unknown state.
				threadRef.current = crypto.randomUUID();
				update(turn => ({ ...turn, error: errorText(error), running: false }));
			}
		},
		[client],
	);

	useEffect(() => {
		if (!first || askedFirst.current) return;
		askedFirst.current = true;
		void ask(first, []);
	}, [first, ask]);
	useEffect(() => () => abortRef.current?.abort(), []);
	useEffect(() => {
		endRef.current?.scrollIntoView({ block: "end" });
	}, [turns]);

	const submit = (): void => {
		const question = draft.trim();
		if (!question || running) return;
		setDraft("");
		void ask(question, turns);
	};

	return (
		<Panel
			title="Side question"
			onClose={onClose}
			footer={
				<form
					className="pn-ask"
					onSubmit={event => {
						event.preventDefault();
						submit();
					}}
				>
					<textarea
						value={draft}
						rows={2}
						placeholder={turns.length > 0 ? "Follow up…" : "Ask about this session…"}
						aria-label="side question"
						onChange={event => setDraft(event.target.value)}
						onKeyDown={event => {
							if (!shouldSubmitOnEnter(event, false)) return;
							event.preventDefault();
							submit();
						}}
					/>
					{running ? (
						<button type="button" className="sh-btn sh-btn-stop" onClick={() => abortRef.current?.abort()}>
							<Square size={11} /> Stop
						</button>
					) : (
						<button type="submit" className="sh-btn sh-btn-primary" disabled={!draft.trim()}>
							<SendHorizontal size={12} /> Ask
						</button>
					)}
				</form>
			}
		>
			{turns.length === 0 && (
				<div className="pn-status">
					The agent answers with this conversation in view. Neither the question nor the answer becomes part of it,
					and closing this panel discards them.
				</div>
			)}
			{turns.map((turn, index) => (
				<section key={index} className="pn-turn">
					<div className="pn-question">{turn.question}</div>
					{turn.answer ? (
						turn.running ? (
							<StreamingMarkdown text={turn.answer} />
						) : (
							<Markdown text={turn.answer} />
						)
					) : (
						turn.running && <div className="pn-note">Thinking…</div>
					)}
					{turn.error && <div className="pn-error">{turn.error}</div>}
				</section>
			))}
			<div ref={endRef} />
		</Panel>
	);
}
