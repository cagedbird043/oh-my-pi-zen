import type { CollabCommandInfo, CollabUiRequest, ImageContent } from "@oh-my-pi/pi-wire";
import { ImagePlus, ListPlus, SendHorizontal, Square, X } from "lucide-react";
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode, RefObject } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { attachImages, imageFiles } from "../../lib/attachments";
import type { ConnectionPhase, GuestClient } from "../../lib/client";
import { type OpenPanel, panelFor, withPanelCommands } from "../../lib/panels";
import { completeSlash, type SlashCompletion } from "../../lib/slash-complete";
import { AskOptions } from "./AskOptions";
import { SLASH_LIST_ID, SlashPalette } from "./SlashPalette";

export interface ComposerProps {
	client: GuestClient;
	phase: ConnectionPhase;
	readOnly: boolean;
	/** Pending host-side UI request this guest can answer. */
	uiRequest: CollabUiRequest | null;
	/** Host agent turn in flight. */
	working: boolean;
	/** Prompts queued behind the running turn. */
	queuedMessageCount: number;
	/** Slash commands the host runs for this guest; null when it runs none. */
	commands?: readonly CollabCommandInfo[] | null;
	/** Opens the panel that answers a picker command here; absent when the host answers no queries. */
	onOpenPanel?(panel: OpenPanel): void;
	/** Text to take over, e.g. a request the history panel rewound; each new object replaces the draft once. */
	draft?: ComposerDraft | null;
}

export interface ComposerDraft {
	text: string;
	images: readonly ImageContent[];
}

/** Textarea metrics: line-height 20px + 8px vertical padding × 2 (kept in sync with shell.css). */
const LINE_PX = 20;
const PAD_Y = 16;
const MAX_ROWS = 8;

function autosize(el: HTMLTextAreaElement | null): void {
	if (!el) return;
	el.style.height = "0px";
	const max = MAX_ROWS * LINE_PX + PAD_Y;
	el.style.height = `${Math.max(LINE_PX + PAD_Y, Math.min(el.scrollHeight, max))}px`;
	el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
}

/**
 * Decides whether an Enter keydown should commit the composer. Returns `false` while an IME
 * composition is active so the keystroke confirms the composition instead of submitting.
 * `nativeEvent.isComposing` covers most browsers; `composing` bridges WebKit, which fires the
 * confirming Enter keydown *after* `compositionend`.
 */
export function shouldSubmitOnEnter(e: KeyboardEvent<HTMLTextAreaElement>, composing: boolean): boolean {
	if (e.key !== "Enter" || e.shiftKey) return false;
	return !(e.nativeEvent.isComposing || composing);
}

/**
 * Tracks IME composition state via a ref the keydown handler reads synchronously. The
 * `compositionend` reset is deferred a tick because WebKit dispatches the confirming Enter
 * keydown after `compositionend`, when `nativeEvent.isComposing` is already `false`.
 */
function useCompositionGuard(): {
	composingRef: RefObject<boolean>;
	onCompositionStart(): void;
	onCompositionEnd(): void;
} {
	const composingRef = useRef(false);
	const onCompositionStart = useCallback((): void => {
		composingRef.current = true;
	}, []);
	const onCompositionEnd = useCallback((): void => {
		setTimeout(() => {
			composingRef.current = false;
		}, 0);
	}, []);
	return { composingRef, onCompositionStart, onCompositionEnd };
}

interface AskEditorProps {
	prefill: string | undefined;
	onSubmit(value: string): void;
}

/**
 * Editor ask input. Rendered with `key={reqId}` so a new request remounts it with a fresh
 * draft seeded from `prefill`, while re-sends of the same request never clobber a half-typed
 * draft. Submits verbatim — whitespace-only responses are intentional.
 */
function AskEditor({ prefill, onSubmit }: AskEditorProps): ReactNode {
	const [draft, setDraft] = useState(prefill ?? "");
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const { composingRef, onCompositionStart, onCompositionEnd } = useCompositionGuard();

	useLayoutEffect(() => {
		autosize(taRef.current);
	}, [draft]);

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
		if (shouldSubmitOnEnter(e, composingRef.current)) {
			e.preventDefault();
			onSubmit(draft);
		}
	};

	return (
		<div className="sh-composer-inner">
			<textarea
				ref={taRef}
				className="sh-composer-input"
				value={draft}
				onChange={e => setDraft(e.target.value)}
				onKeyDown={onKeyDown}
				onCompositionStart={onCompositionStart}
				onCompositionEnd={onCompositionEnd}
				placeholder="type your response…"
				rows={1}
				spellCheck={false}
			/>
			<div className="sh-composer-actions">
				<button
					type="button"
					className="sh-btn sh-btn-primary"
					onClick={() => onSubmit(draft)}
					title="submit response"
				>
					<SendHorizontal size={12} /> <span className="sh-btn-label">Submit</span>
				</button>
			</div>
		</div>
	);
}

/** Memoized on its snapshot fields, so streaming frames that leave them untouched skip it. */
export const Composer = memo(function Composer({
	client,
	phase,
	readOnly,
	uiRequest,
	working,
	queuedMessageCount,
	commands: hostCommands = null,
	onOpenPanel,
	draft = null,
}: ComposerProps): ReactNode {
	const [text, setText] = useState("");
	const taRef = useRef<HTMLTextAreaElement | null>(null);
	const { composingRef, onCompositionStart, onCompositionEnd } = useCompositionGuard();

	const live = phase === "live";
	const canPrompt = live && !readOnly;
	const busy = working;
	const queued = queuedMessageCount;
	const [images, setImages] = useState<readonly ImageContent[]>([]);
	const [attachError, setAttachError] = useState<string | null>(null);
	const [dropping, setDropping] = useState(false);
	/** Row picked with the arrow keys; null while the first row is only a suggestion. */
	const [picked, setPicked] = useState<number | null>(null);
	/** Draft whose palette Esc closed; typing on opens it again. */
	const [closedFor, setClosedFor] = useState<string | null>(null);
	const fileRef = useRef<HTMLInputElement | null>(null);
	/** Attach operations run in order, so two quick pastes never overwrite each other. */
	const attachChain = useRef<Promise<readonly ImageContent[]>>(Promise.resolve([]));
	const canSend = canPrompt && (text.trim().length > 0 || images.length > 0);

	const commands = useMemo(
		() => (hostCommands && onOpenPanel ? withPanelCommands(hostCommands) : hostCommands),
		[hostCommands, onOpenPanel],
	);
	const completions = useMemo(
		() => (commands && canPrompt && text.startsWith("/") ? completeSlash(text, commands) : null),
		[commands, canPrompt, text],
	);
	const paletteOpen = completions !== null && completions.items.length > 0 && closedFor !== text;
	const activeRow = paletteOpen ? Math.min(picked ?? 0, completions.items.length - 1) : 0;

	useLayoutEffect(() => {
		autosize(taRef.current);
	}, [text, uiRequest?.reqId]);

	const edit = (next: string): void => {
		setText(next);
		setPicked(null);
	};

	const setAttachments = (next: readonly ImageContent[]): void => {
		attachChain.current = Promise.resolve(next);
		setImages(next);
	};

	useEffect(() => {
		if (!draft) return;
		setText(draft.text);
		setPicked(null);
		attachChain.current = Promise.resolve(draft.images);
		setImages(draft.images);
		taRef.current?.focus();
	}, [draft]);

	const attach = (files: readonly File[]): void => {
		if (files.length === 0 || !canPrompt) return;
		setAttachError(null);
		const chain = attachChain.current.then(async current => {
			try {
				return await attachImages(current, files);
			} catch (error) {
				setAttachError(error instanceof Error ? error.message : String(error));
				return current;
			}
		});
		attachChain.current = chain;
		void chain.then(next => {
			// Sent or edited meanwhile: that newer list stands.
			if (attachChain.current === chain) setImages(next);
		});
	};

	const send = (followUp = false): void => {
		if (!canSend) return;
		const trimmed = text.trim();
		const options = followUp ? { followUp } : undefined;
		const panel = onOpenPanel && images.length === 0 ? panelFor(trimmed) : undefined;
		if (panel) onOpenPanel?.(panel);
		else if (commands && trimmed.startsWith("/")) client.sendCommand(trimmed, images, options);
		else client.sendPrompt(trimmed, images, options);
		edit("");
		setAttachments([]);
		setAttachError(null);
	};

	const accept = (item: SlashCompletion): void => {
		edit(item.insert);
		// A finished invocation needs no further rows; Enter now runs it.
		if (!item.insert.endsWith(" ")) setClosedFor(item.insert);
		taRef.current?.focus();
	};

	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
		const composing = e.nativeEvent.isComposing || composingRef.current;
		if (paletteOpen && !composing) {
			const { items, exact } = completions;
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				setPicked((activeRow + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
				return;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				setClosedFor(text);
				return;
			}
			const enter = e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey;
			if ((e.key === "Tab" && !e.shiftKey) || (enter && (picked !== null || !exact))) {
				e.preventDefault();
				accept(items[activeRow]!);
				return;
			}
		}
		if (shouldSubmitOnEnter(e, composingRef.current)) {
			e.preventDefault();
			send(e.ctrlKey || e.metaKey);
		}
	};

	const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
		const files = imageFiles(e.clipboardData);
		if (files.length === 0) return;
		e.preventDefault();
		attach(files);
	};

	const onDrop = (e: DragEvent<HTMLDivElement>): void => {
		e.preventDefault();
		setDropping(false);
		attach(imageFiles(e.dataTransfer));
	};

	if (uiRequest && canPrompt) {
		return (
			<div className="sh-composer sh-composer-ask">
				<div className="sh-ask-title">{uiRequest.title}</div>
				{uiRequest.kind === "select" ? (
					<AskOptions request={uiRequest} onPick={label => client.sendUiResponse(uiRequest.reqId, label)} />
				) : (
					<AskEditor
						key={uiRequest.reqId}
						prefill={uiRequest.prefill}
						onSubmit={value => client.sendUiResponse(uiRequest.reqId, value)}
					/>
				)}
				<div className="sh-composer-actions sh-ask-actions">
					<button type="button" className="sh-btn" onClick={() => client.sendUiResponse(uiRequest.reqId)}>
						Cancel
					</button>
					{busy && (
						<button
							type="button"
							className="sh-btn sh-btn-stop"
							onClick={() => client.sendAbort()}
							disabled={!live}
							title="stop the current turn"
						>
							<Square size={11} /> <span className="sh-btn-label">Stop</span>
						</button>
					)}
				</div>
			</div>
		);
	}

	return (
		<div
			className={dropping ? "sh-composer sh-composer-drop" : "sh-composer"}
			onDragOver={e => {
				if (!canPrompt || !e.dataTransfer.types.includes("Files")) return;
				e.preventDefault();
				setDropping(true);
			}}
			onDragLeave={() => setDropping(false)}
			onDrop={onDrop}
		>
			{paletteOpen && <SlashPalette items={completions.items} active={activeRow} onPick={accept} />}
			{attachError && (
				<div className="sh-attach-error" role="alert">
					{attachError}
				</div>
			)}
			{images.length > 0 && (
				<div className="sh-attachments">
					{images.map((image, index) => (
						<div key={index} className="sh-attachment">
							<img src={`data:${image.mimeType};base64,${image.data}`} alt={`attachment ${index + 1}`} />
							<button
								type="button"
								onClick={() => setAttachments(images.filter((_, at) => at !== index))}
								aria-label={`remove attachment ${index + 1}`}
							>
								<X size={12} />
							</button>
						</div>
					))}
				</div>
			)}
			<div className="sh-composer-inner">
				<textarea
					ref={taRef}
					className="sh-composer-input"
					value={text}
					onChange={e => edit(e.target.value)}
					onKeyDown={onKeyDown}
					onPaste={onPaste}
					role="combobox"
					aria-expanded={paletteOpen}
					aria-controls={SLASH_LIST_ID}
					aria-activedescendant={paletteOpen ? `${SLASH_LIST_ID}-${activeRow}` : undefined}
					onCompositionStart={onCompositionStart}
					onCompositionEnd={onCompositionEnd}
					placeholder={
						readOnly
							? "Read-only session — watching only"
							: live
								? commands
									? "Prompt, or / for commands…"
									: "Prompt the host agent…"
								: "Waiting for the session…"
					}
					disabled={!canPrompt}
					rows={1}
					spellCheck={false}
				/>
				<div className="sh-composer-actions">
					{busy && queued > 0 && (
						<span className="sh-queued">
							<span className="sh-queued-label">queued </span>×{queued}
						</span>
					)}
					{busy && !readOnly && (
						<button
							type="button"
							className="sh-btn sh-btn-stop"
							onClick={() => client.sendAbort()}
							disabled={!live}
							title="stop the current turn"
						>
							<Square size={11} /> <span className="sh-btn-label">Stop</span>
						</button>
					)}
					{canPrompt && (
						<>
							<input
								ref={fileRef}
								type="file"
								accept="image/*"
								multiple
								hidden
								onChange={e => {
									attach([...(e.target.files ?? [])]);
									e.target.value = "";
								}}
							/>
							<button
								type="button"
								className="sh-btn sh-btn-icon"
								onClick={() => fileRef.current?.click()}
								title="attach images (paste and drop work too)"
								aria-label="attach images"
							>
								<ImagePlus size={15} />
							</button>
						</>
					)}
					{busy && canSend && (
						<button
							type="button"
							className="sh-btn"
							onClick={() => send(true)}
							title="queue until the current turn ends (Ctrl+Enter)"
							aria-label="queue message"
						>
							<ListPlus size={13} /> <span className="sh-btn-label">Queue</span>
						</button>
					)}
					<button
						type="button"
						className="sh-btn sh-btn-primary"
						onClick={() => send()}
						disabled={!canSend}
						title={busy ? "send now, steering the current turn (Enter)" : "send (Enter)"}
					>
						<SendHorizontal size={12} /> <span className="sh-btn-label">Send</span>
					</button>
				</div>
			</div>
		</div>
	);
});
