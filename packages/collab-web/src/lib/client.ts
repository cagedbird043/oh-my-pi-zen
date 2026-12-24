/**
 * Guest-side session replica for the collab web client.
 *
 * Owns the relay socket, applies host frames in strict arrival order, and
 * exposes an immutable {@link GuestSnapshot} through a
 * `useSyncExternalStore`-compatible subscribe/getSnapshot pair. The snapshot
 * object (and every replaced collection inside it) gets a new reference per
 * commit, so React change detection is reference equality all the way.
 *
 * High-rate frames (streaming `message_update`, `tool_execution_update`,
 * subagent progress) are applied immediately but published at most once per
 * animation frame; every other frame publishes synchronously, flushing any
 * pending state with it, so the published end state is unchanged.
 */

import type {
	AgentSnapshot,
	AssistantMessage,
	CollabCommandInfo,
	CollabQuery,
	CollabQueryKind,
	CollabQueryMap,
	CollabQueryResult,
	CollabUiRequest,
	CollabUiResponseValue,
	CompactionEntry,
	HostFrame,
	ImageContent,
	SessionEntry,
	SessionHeader,
	SessionState,
	SubagentLifecyclePayload,
	SubagentProgressPayload,
} from "@oh-my-pi/pi-wire";
import { takeAutoRejoin } from "@oh-my-pi/pi-wire";
import {
	IDLE_COMPACTION_MARKER_MESSAGE_TYPE,
	type IdleCompactionMarkerInfo,
	isIdleCompactionMarkerInfo,
} from "../../../coding-agent/src/session/compaction/labels";
import { importRoomKey } from "./codec";
import { compactionNotice } from "./compaction";
import { COLLAB_PROTO, encodeBase64Url, parseCollabLink } from "./link";
import { CollabSocket } from "./socket";

export type ConnectionPhase = "connecting" | "waiting" | "live" | "reconnecting" | "ended";

export interface ActiveTool {
	toolCallId: string;
	toolName: string;
	args: unknown;
	intent?: string;
	partialResult?: unknown;
	startedAt: number;
}

export interface Notice {
	id: number;
	level: "info" | "warning" | "error";
	message: string;
	at: number;
	/** Lets progress indicators track a pass independently of its displayed method or outcome. */
	compaction?: "running" | "ended";
}

export interface GuestSnapshot {
	phase: ConnectionPhase;
	endedReason: string | null;
	/** Link to the room the host moved this guest to; the session here has ended. */
	movedTo: string | null;
	header: SessionHeader | null;
	entries: readonly SessionEntry[];
	state: SessionState | null;
	agents: readonly AgentSnapshot[];
	/** Keyed by `payload.progress.id`. */
	progress: ReadonlyMap<string, SubagentProgressPayload>;
	/** Keyed by `payload.id`. */
	lifecycle: ReadonlyMap<string, SubagentLifecyclePayload>;
	/** Streaming assistant ghost; held until the matching entry lands. */
	stream: AssistantMessage | null;
	streamDone: boolean;
	activeTools: ReadonlyMap<string, ActiveTool>;
	/** agent_start..agent_end, reconciled by state.isStreaming. */
	working: boolean;
	/** True when this guest joined through a read-only (view) link. */
	readOnly: boolean;
	/** Pending host-side UI request (`ask` select/editor) this guest can answer. */
	uiRequest: CollabUiRequest | null;
	/** Slash commands this guest may run; null until the host lists them (read-only link, older host). */
	commands: readonly CollabCommandInfo[] | null;
	/** The host answers {@link GuestClient.query}, and this guest may ask for more than images. */
	panels: boolean;
	/** Commands this guest ran, newest last; private to this browser. */
	commandRuns: readonly CommandRun[];
	/** Capped at 50, newest last. */
	notices: readonly Notice[];
	/** Snapshot download progress between `welcome` and its final chunk, else null. */
	loading: { received: number; total: number } | null;
	history: { remaining: number; loading: boolean; error: string | null };
}

/** One slash command this guest ran on the host. */
export interface CommandRun {
	reqId: number;
	text: string;
	output: string;
	/** `warned`: the command ended normally, but the host warned about it (often a refusal). */
	status: "running" | "done" | "warned" | "failed";
	warned?: boolean;
	error?: string;
}

const MAX_COMMAND_RUNS = 5;
const MAX_NOTICES = 50;
const TRANSCRIPT_TIMEOUT_MS = 10_000;
/** Mirrors the TUI guest's WELCOME_TIMEOUT_MS: a host that never answers hello ends the join. */
const WELCOME_TIMEOUT_MS = 30_000;
/** Mirrors the TUI guest's SNAPSHOT_PROGRESS_TIMEOUT_MS: every snapshot chunk must make progress. */
const SNAPSHOT_PROGRESS_TIMEOUT_MS = 30_000;
/** Commit delay when `requestAnimationFrame` is unavailable (tests, non-DOM hosts). */
const FRAME_FALLBACK_MS = 16;

/** Runs `callback` on the next animation frame; returns its cancel function. */
function scheduleFrame(callback: () => void): () => void {
	const frames = globalThis as {
		requestAnimationFrame?: (callback: () => void) => number;
		cancelAnimationFrame?: (id: number) => void;
	};
	if (typeof frames.requestAnimationFrame === "function" && typeof frames.cancelAnimationFrame === "function") {
		const id = frames.requestAnimationFrame(callback);
		return () => frames.cancelAnimationFrame?.(id);
	}
	const timer = setTimeout(callback, FRAME_FALLBACK_MS);
	return () => clearTimeout(timer);
}

/** High-rate frames whose publish is deferred to the next animation frame. */
function isCoalescable(frame: HostFrame): boolean {
	if (frame.t === "event")
		return frame.event.type === "message_update" || frame.event.type === "tool_execution_update";
	return frame.t === "bus" && frame.channel === "task:subagent:progress";
}

/**
 * One fetch-transcript round trip.
 * - `rows`: decoded JSONL from `fromByte`; `newSize` is the next offset base.
 * - `error`: terminal read failure reported by the host (unchanged cursor);
 *   callers must surface it and stop polling instead of hot retrying.
 * Transient failures (timeout, session end) resolve `null` and are retryable.
 */
export type TranscriptResult = { kind: "rows"; text: string; newSize: number } | { kind: "error"; message: string };

interface PendingTranscript {
	resolve: (result: TranscriptResult | null) => void;
	timer: Timer;
}

interface PendingQuery extends PromiseWithResolvers<CollabQueryResult> {
	onDelta?: (text: string) => void;
}

export interface QueryOptions {
	signal?: AbortSignal;
	/** Receives the parts a host streams ahead of the result. */
	onDelta?: (text: string) => void;
}

/**
 * The entries on the branch that ends at `leafId`, oldest first; undefined when that leaf is not among them.
 * Entries before a loaded tail stay out of reach, so the walk ends where the parents do.
 */
function branchEntries(entries: readonly SessionEntry[], leafId: string | null): SessionEntry[] | undefined {
	const byId = new Map<string, SessionEntry>();
	for (const entry of entries) byId.set(entry.id, entry);
	if (leafId !== null && !byId.has(leafId)) return undefined;
	const branch: SessionEntry[] = [];
	for (let id = leafId; id !== null;) {
		const entry = byId.get(id);
		if (!entry) break;
		// A corrupt parent cycle must not loop.
		byId.delete(id);
		branch.push(entry);
		id = entry.parentId;
	}
	return branch.reverse();
}

export class GuestClient {
	readonly #socket: CollabSocket;
	readonly #name: string;
	/** base64url write token from a full link; absent when joined via a view link. */
	readonly #writeToken: string | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #pendingTranscripts = new Map<number, PendingTranscript>();
	readonly #pendingQueries = new Map<number, PendingQuery>();
	#queries = false;
	#reqSeq = 0;
	#noticeSeq = 0;
	#everConnected = false;
	#welcomed = false;
	#autoRejoins: number[] = [];
	#welcomeTimer: Timer | null = null;
	#snapshotProgressTimer: Timer | null = null;
	#historyStart = 0;
	#historyError: string | null = null;
	#pendingHistory: { reqId: number; before: number; beforeId: string; timer: Timer } | null = null;

	#phase: ConnectionPhase = "connecting";
	#endedReason: string | null = null;
	#movedTo: string | null = null;
	/** Entry the next one follows; undefined on hosts that do not say, whose entries all show. */
	#leafId: string | null | undefined;
	#header: SessionHeader | null = null;
	#entries: SessionEntry[] = [];
	/**
	 * Snapshot in flight since `welcome`: chunk entries, plus live `entry`
	 * frames that arrived meanwhile (published after the snapshot, at the tail).
	 */
	#pendingSnapshot: { entries: SessionEntry[]; live: SessionEntry[]; total: number } | null = null;
	#state: SessionState | null = null;
	#agents: readonly AgentSnapshot[] = [];
	#progress: ReadonlyMap<string, SubagentProgressPayload> = new Map();
	#lifecycle: ReadonlyMap<string, SubagentLifecyclePayload> = new Map();
	/**
	 * Bus-map keys absent from the latest `agents` frame. Progress can arrive
	 * before its agent is listed, so such keys survive one `agents` frame and
	 * are pruned only if the next one still omits them.
	 */
	#unlistedBusIds = new Set<string>();
	#stream: AssistantMessage | null = null;
	#streamDone = false;
	#activeTools: ReadonlyMap<string, ActiveTool> = new Map();
	#working = false;
	#readOnly = false;
	#uiRequest: CollabUiRequest | null = null;
	#uiRequestQueue: CollabUiRequest[] = [];
	#commands: readonly CollabCommandInfo[] | null = null;
	#commandRuns: readonly CommandRun[] = [];
	#notices: readonly Notice[] = [];
	/** Undefined between passes; null until a live entry identifies what this pass actually committed. */
	#compactionRecord: CompactionEntry | IdleCompactionMarkerInfo | null | undefined;
	#snapshot: GuestSnapshot;
	/**
	 * Published entries array, cached across commits: rebuilt only when
	 * `#entries` is mutated (welcome/snapshot-chunk/entry frames). Every
	 * other frame (streaming message_update, state, bus, agents) reuses the
	 * same reference, so entry-identity consumers (Transcript memo,
	 * useSyncExternalStore) skip their O(n) scans per token.
	 */
	#publishedEntries: readonly SessionEntry[] = [];
	/** Cancels the scheduled deferred commit; null when none is pending. */
	#cancelFrameCommit: (() => void) | null = null;

	/** @throws Error when the link does not parse. */
	constructor(link: string, displayName: string, options: { awaitRoom?: boolean } = {}) {
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		this.#name = displayName;
		this.#writeToken = parsed.writeToken ? encodeBase64Url(parsed.writeToken) : undefined;
		this.#socket = new CollabSocket({
			wsUrl: parsed.wsUrl,
			role: "guest",
			key: importRoomKey(parsed.key),
			awaitRoom: options.awaitRoom,
		});
		this.#socket.onOpen = () => this.#handleOpen();
		this.#socket.onFrame = frame => this.#applyFrameSafe(frame);
		this.#socket.onClose = (reason, willReconnect) => this.#handleClose(reason, willReconnect);
		this.#snapshot = this.#buildSnapshot();
	}

	connect(): void {
		if (this.#phase === "ended") {
			this.#phase = "connecting";
			this.#endedReason = null;
			this.#commit();
		}
		this.#socket.connect();
		if (!this.#welcomed && this.#welcomeTimer === null) {
			this.#welcomeTimer = setTimeout(() => {
				this.#welcomeTimer = null;
				if (!this.#welcomed) this.#end("timed out waiting for the host's welcome");
			}, WELCOME_TIMEOUT_MS);
		}
	}

	close(): void {
		this.#clearWelcomeTimer();
		this.#clearSnapshotProgressTimer();
		this.#clearHistory();
		this.#socket.close();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Cached stable reference; replaced per commit (at most once per animation frame for streaming frames). */
	getSnapshot(): GuestSnapshot {
		return this.#snapshot;
	}

	/**
	 * Prompts the host; `images` ride in the same `prompt` frame (omitted when empty). `followUp` waits for the
	 * running turn instead of steering it.
	 */
	sendPrompt(text: string, images?: readonly ImageContent[], options?: { followUp?: boolean }): void {
		this.#socket.send({
			t: "prompt",
			text,
			...(images && images.length > 0 ? { images: [...images] } : {}),
			...(options?.followUp ? { followUp: true } : {}),
		});
	}

	/** Runs a slash command on the host; its output arrives in `commandRuns`, never in the transcript. */
	sendCommand(text: string, images?: readonly ImageContent[], options?: { followUp?: boolean }): void {
		const reqId = ++this.#reqSeq;
		const run: CommandRun = { reqId, text, output: "", status: "running" };
		this.#commandRuns = [...this.#commandRuns, run].slice(-MAX_COMMAND_RUNS);
		this.#socket.send({
			t: "command",
			reqId,
			text,
			...(images && images.length > 0 ? { images: [...images] } : {}),
			...(options?.followUp ? { followUp: true } : {}),
		});
		this.#commit();
	}

	dismissCommand(reqId: number): void {
		this.#commandRuns = this.#commandRuns.filter(run => run.reqId !== reqId);
		this.#commit();
	}

	#updateCommand(reqId: number, update: (run: CommandRun) => CommandRun): void {
		this.#commandRuns = this.#commandRuns.map(run => (run.reqId === reqId ? update(run) : run));
	}

	/** The host answers a command only on the connection that sent it. */
	#dropCommands(): void {
		this.#commands = null;
		this.#commandRuns = this.#commandRuns.map(run =>
			run.status === "running"
				? { ...run, status: "failed", error: "Connection lost; the command may still have run on the host." }
				: run,
		);
	}

	sendUiResponse(reqId: number, value?: CollabUiResponseValue): void {
		this.#socket.send({ t: "ui-response", reqId, value });
		if (this.#uiRequest?.reqId === reqId) {
			this.#showNextUiRequest();
			this.#commit();
		}
	}

	sendAbort(): void {
		this.#socket.send({ t: "abort" });
	}

	/** The `.`/`c` continue shortcut: the host resumes its agent, interrupting a running turn first. */
	sendResume(): void {
		this.#socket.send({ t: "resume" });
	}

	/** Empty Enter: the host interrupts a run that has queued input and continues it with that input. */
	sendDeliverQueue(): void {
		this.#socket.send({ t: "deliver-queue" });
	}

	sendAgentCmd(cmd: "chat" | "kill" | "revive", agentId: string, text?: string): void {
		this.#socket.send({ t: "agent-cmd", cmd, agentId, text });
	}

	/**
	 * Incremental subagent-transcript read. Resolves a {@link TranscriptResult}
	 * (`rows` or terminal `error`), or `null` on transient failure (10s timeout,
	 * session end) where re-polling from the same cursor is correct.
	 */
	fetchTranscript(agentId: string, fromByte: number): Promise<TranscriptResult | null> {
		const reqId = ++this.#reqSeq;
		const { promise, resolve } = Promise.withResolvers<TranscriptResult | null>();
		const timer = setTimeout(() => {
			this.#pendingTranscripts.delete(reqId);
			resolve(null);
		}, TRANSCRIPT_TIMEOUT_MS);
		this.#pendingTranscripts.set(reqId, { resolve, timer });
		this.#socket.send({ t: "fetch-transcript", reqId, agentId, fromByte });
		return promise;
	}

	/**
	 * Asks the host one question. Rejects with a message to show when the host refuses, is too old to answer, or the
	 * connection drops first.
	 */
	query<K extends CollabQueryKind>(
		kind: K,
		request: CollabQueryMap[K]["request"],
		{ signal, onDelta }: QueryOptions = {},
	): Promise<CollabQueryMap[K]["result"]> {
		if (this.#phase !== "live") return Promise.reject(new Error("is unavailable while disconnected"));
		if (!this.#queries) return Promise.reject(new Error("needs a newer omp on the host"));
		const reqId = ++this.#reqSeq;
		const pending: PendingQuery = { ...Promise.withResolvers<CollabQueryResult>(), onDelta };
		this.#pendingQueries.set(reqId, pending);
		signal?.addEventListener(
			"abort",
			() => {
				if (!this.#pendingQueries.delete(reqId)) return;
				this.#socket.send({ t: "query-cancel", reqId });
				pending.reject(new Error("Stopped."));
			},
			{ once: true },
		);
		// The kind ties request and result together; TypeScript cannot follow that through the union.
		this.#socket.send({ t: "query", reqId, query: { kind, ...request } as CollabQuery });
		return pending.promise as Promise<CollabQueryMap[K]["result"]>;
	}

	#dropQueries(): void {
		for (const { reject } of this.#pendingQueries.values()) reject(new Error("was interrupted by a lost connection"));
		this.#pendingQueries.clear();
	}

	/** Fetch exactly the preceding bounded page using the transcript request path. */
	loadEarlier = (): void => {
		if (this.#phase !== "live" || this.#historyStart === 0 || this.#pendingHistory) return;
		const beforeId = this.#entries[0]?.id;
		if (!beforeId) return;
		const reqId = ++this.#reqSeq;
		const before = this.#historyStart;
		const timer = setTimeout(() => {
			this.#pendingHistory = null;
			this.#historyError = "timed out loading earlier history; try again";
			this.#commit();
		}, SNAPSHOT_PROGRESS_TIMEOUT_MS);
		this.#pendingHistory = { reqId, before, beforeId, timer };
		this.#historyError = null;
		this.#socket.send({ t: "fetch-transcript", reqId, agentId: "", fromByte: 0, history: { before, beforeId } });
		this.#commit();
	};

	#clearHistory(): void {
		if (this.#pendingHistory) clearTimeout(this.#pendingHistory.timer);
		this.#pendingHistory = null;
		this.#historyError = null;
	}

	/**
	 * Test seam: apply a synthetic host frame through the real apply path. With
	 * `flush` (default), a commit deferred to the next animation frame is
	 * published now, so the snapshot reflects the frame on return.
	 */
	applyFrameForTest(frame: HostFrame, options: { flush?: boolean } = {}): void {
		this.#applyFrameSafe(frame);
		if ((options.flush ?? true) && this.#cancelFrameCommit !== null) this.#commit();
	}

	#sendHello(): void {
		this.#socket.send({
			t: "hello",
			proto: COLLAB_PROTO,
			name: this.#name,
			writeToken: this.#writeToken,
			capabilities: {
				tail: true,
				compression: typeof DecompressionStream === "function" ? ["deflate"] : undefined,
				commands: true,
			},
		});
	}

	#handleOpen(): void {
		this.#sendHello();
		// Before the first welcome, connect()'s timer already covers this hello.
		if (this.#welcomed) this.#armRejoinTimer();
		this.#phase = this.#everConnected ? "reconnecting" : "waiting";
		this.#everConnected = true;
		this.#commit();
	}

	/**
	 * Say hello again after the host dropped this guest, within the auto-rejoin
	 * budget. A welcome that does not follow retries through the same budget. Once
	 * the budget is spent the session ends, leaving the rejoin to the user.
	 */
	#rejoin(message: string): void {
		if (!takeAutoRejoin(this.#autoRejoins)) {
			this.#end(message);
			return;
		}
		this.#clearSnapshotProgressTimer();
		this.#pendingSnapshot = null;
		this.#clearUiRequests();
		this.#dropCommands();
		this.#dropQueries();
		this.#phase = "reconnecting";
		this.#sendHello();
		this.#armRejoinTimer();
		this.#commit();
	}

	/** A post-join hello the host never welcomes retries through the rejoin budget. */
	#armRejoinTimer(): void {
		this.#clearWelcomeTimer();
		this.#welcomeTimer = setTimeout(() => {
			this.#welcomeTimer = null;
			if (this.#phase === "live" || this.#phase === "ended") return;
			this.#rejoin("timed out waiting for the host's welcome");
		}, WELCOME_TIMEOUT_MS);
	}

	#handleClose(reason: string, willReconnect: boolean): void {
		this.#clearSnapshotProgressTimer();
		this.#clearHistory();
		if (this.#phase === "ended") return;
		if (willReconnect) {
			// The reopened socket's hello arms its own timer.
			if (this.#welcomed) this.#clearWelcomeTimer();
			this.#dropCommands();
			this.#dropQueries();
			this.#phase = "reconnecting";
			// The next welcome restarts the snapshot; drop the partial one.
			this.#pendingSnapshot = null;
			this.#commit();
			return;
		}
		this.#end(reason);
	}

	#end(reason: string): void {
		if (this.#phase === "ended") return;
		this.#clearWelcomeTimer();
		this.#clearSnapshotProgressTimer();
		this.#clearHistory();
		this.#phase = "ended";
		this.#endedReason = reason;
		this.#pendingSnapshot = null;
		for (const [, pending] of this.#pendingTranscripts) {
			clearTimeout(pending.timer);
			pending.resolve(null);
		}
		this.#pendingTranscripts.clear();
		this.#clearUiRequests();
		this.#dropCommands();
		this.#dropQueries();
		this.#commit();
		this.#socket.close();
	}

	#clearWelcomeTimer(): void {
		if (this.#welcomeTimer !== null) {
			clearTimeout(this.#welcomeTimer);
			this.#welcomeTimer = null;
		}
	}

	#armSnapshotProgressTimer(): void {
		this.#clearSnapshotProgressTimer();
		this.#snapshotProgressTimer = setTimeout(() => {
			this.#snapshotProgressTimer = null;
			this.#end("timed out waiting for the host's session snapshot");
		}, SNAPSHOT_PROGRESS_TIMEOUT_MS);
	}

	#clearSnapshotProgressTimer(): void {
		if (this.#snapshotProgressTimer !== null) {
			clearTimeout(this.#snapshotProgressTimer);
			this.#snapshotProgressTimer = null;
		}
	}

	/** Surfaces apply failures instead of letting the socket's recv chain swallow them. */
	#applyFrameSafe(frame: HostFrame): void {
		try {
			this.#applyFrame(frame);
		} catch (err) {
			console.warn("collab: failed to apply frame", frame.t, err);
			if (frame.t === "welcome") {
				const reason = `failed to apply session snapshot: ${err instanceof Error ? err.message : String(err)}`;
				// A failed welcome must never go live through its snapshot chunks. A
				// guest already in the session says hello again instead, which also
				// drops any earlier welcome's snapshot and timer.
				if (this.#welcomed) this.#rejoin(reason);
				else this.#end(reason);
				return;
			}
			this.#pushNotice("error", `failed to apply ${frame.t} frame`);
			this.#commit();
		}
	}

	#applyFrame(frame: HostFrame): void {
		switch (frame.t) {
			case "welcome": {
				// Read every field that can throw on a malformed frame before any
				// state changes, so a failed welcome leaves the guest as it was.
				const agents = [...frame.agents];
				const working = frame.state.isStreaming;
				// A fresh welcome (first join or reconnect) restarts the snapshot.
				// Entries already on screen stay until the new snapshot replaces
				// them once complete, so a resync never blanks the transcript.
				this.#header = frame.header;
				this.#clearHistory();
				this.#historyStart = frame.snapshotStart ?? 0;
				if (frame.entryCount === 0) {
					this.#entries = [];
					this.#publishedEntries = [];
					this.#pendingSnapshot = null;
				} else {
					this.#pendingSnapshot = { entries: [], live: [], total: frame.entryCount - this.#historyStart };
				}
				this.#state = frame.state;
				this.#leafId = frame.state.leafId;
				this.#agents = agents;
				this.#stream = null;
				this.#streamDone = false;
				this.#activeTools = new Map();
				this.#progress = new Map();
				this.#lifecycle = new Map();
				this.#unlistedBusIds.clear();
				this.#working = working;
				this.#compactionRecord = undefined;
				this.#readOnly = frame.readOnly === true;
				this.#queries = frame.queries === true;
				this.#clearUiRequests();
				this.#welcomed = true;
				this.#clearWelcomeTimer();
				if (frame.entryCount === 0) {
					this.#clearSnapshotProgressTimer();
					this.#phase = "live";
				} else {
					this.#armSnapshotProgressTimer();
				}
				this.#endedReason = null;
				break;
			}
			case "snapshot-chunk": {
				// Buffer fragments and publish the transcript once, when the
				// snapshot completes (as the TUI guest does). Intermediate chunks
				// only advance `loading`: publishing entries per chunk re-renders
				// the transcript per chunk, and a 50 MB session is ~100 chunks.
				const pending = this.#pendingSnapshot;
				if (pending === null) return;
				pending.entries.push(...frame.entries);
				// Complete on `final` or once every promised entry arrived, so a
				// lost final chunk doesn't strand a fully received transcript.
				if (!frame.final && pending.entries.length < pending.total) {
					this.#armSnapshotProgressTimer();
					break;
				}
				this.#entries = pending.entries;
				this.#entries.push(...pending.live);
				this.#pendingSnapshot = null;
				this.#clearSnapshotProgressTimer();
				this.#phase = "live";
				this.#publishBranch();
				break;
			}
			case "entry":
				if (this.#compactionRecord !== undefined) {
					const entry = frame.entry;
					if (entry.type === "compaction") this.#compactionRecord = entry;
					else if (
						entry.type === "custom_message" &&
						entry.customType === IDLE_COMPACTION_MARKER_MESSAGE_TYPE &&
						entry.display &&
						isIdleCompactionMarkerInfo(entry.details)
					) {
						this.#compactionRecord = entry.details;
					}
				}
				// The committed row supersedes the finished stream ghost, even when
				// the row is buffered behind an in-flight snapshot.
				if (this.#streamDone && frame.entry.type === "message" && frame.entry.message.role === "assistant") {
					this.#stream = null;
					this.#streamDone = false;
				}
				this.#appendEntry(frame.entry);
				break;
			case "event":
				this.#applyEvent(frame.event);
				break;
			case "state":
				this.#state = frame.state;
				if (frame.state.leafId !== this.#leafId) {
					this.#leafId = frame.state.leafId;
					this.#publishBranch();
				}
				// Host state is authoritative for liveness in both directions: the
				// payload is built at fire time, so `isStreaming` is never stale.
				// This covers a connected guest that misses the discrete `agent_start`
				// without receiving a new `welcome` (for example, mid-stream).
				this.#working = frame.state.isStreaming;
				if (!frame.state.isStreaming) {
					// Host idle implies no tool can be running, so clear any card
					// pinned by a dropped `tool_execution_end` off this signal.
					this.#activeTools = new Map();
					if (this.#streamDone) {
						this.#stream = null;
						this.#streamDone = false;
					}
				}
				break;
			case "agents":
				this.#agents = [...frame.agents];
				this.#pruneBusMaps();
				break;
			case "bus":
				if (frame.channel === "task:subagent:progress") {
					const payload = frame.data as SubagentProgressPayload;
					this.#progress = new Map(this.#progress).set(payload.progress.id, payload);
				} else if (frame.channel === "task:subagent:lifecycle") {
					const payload = frame.data as SubagentLifecyclePayload;
					this.#lifecycle = new Map(this.#lifecycle).set(payload.id, payload);
				}
				break;
			case "ui-request":
				if (this.#uiRequest) this.#uiRequestQueue = [...this.#uiRequestQueue, frame.request];
				else this.#uiRequest = frame.request;
				break;
			case "ui-request-end":
				if (this.#uiRequest?.reqId === frame.reqId) this.#showNextUiRequest();
				else this.#uiRequestQueue = this.#uiRequestQueue.filter(request => request.reqId !== frame.reqId);
				break;
			case "transcript": {
				const history = this.#pendingHistory;
				if (history?.reqId === frame.reqId) {
					this.#clearHistory();
					const page = frame.history;
					if (frame.error) this.#historyError = frame.error;
					else if (
						!page ||
						page.before !== this.#historyStart ||
						page.start < 0 ||
						page.start >= page.before ||
						page.entries.length !== page.before - page.start ||
						this.#entries[0]?.id !== history.beforeId
					) {
						this.#historyError = "history boundary changed; rejoin to load history";
					} else {
						this.#historyStart = page.start;
						this.#entries = [...page.entries, ...this.#entries];
						this.#publishBranch();
					}
					break;
				}
				const pending = this.#pendingTranscripts.get(frame.reqId);
				if (pending) {
					this.#pendingTranscripts.delete(frame.reqId);
					clearTimeout(pending.timer);
					pending.resolve(
						frame.error !== undefined
							? { kind: "error", message: frame.error }
							: { kind: "rows", text: frame.text, newSize: frame.newSize },
					);
				}
				break;
			}
			case "query-delta":
				this.#pendingQueries.get(frame.reqId)?.onDelta?.(frame.text);
				return;
			case "query-result": {
				const pending = this.#pendingQueries.get(frame.reqId);
				this.#pendingQueries.delete(frame.reqId);
				if (frame.result !== undefined) pending?.resolve(frame.result);
				else pending?.reject(new Error(frame.error ?? "the host sent no answer"));
				return; // answers go to their caller, not into the snapshot
			}
			case "commands":
				this.#commands = frame.commands;
				break;
			case "command-output":
				this.#updateCommand(frame.reqId, run => ({
					...run,
					output: run.output ? `${run.output}\n\n${frame.text}` : frame.text,
					warned: run.warned || frame.level === "warning",
				}));
				break;
			case "command-end":
				this.#updateCommand(frame.reqId, run => ({
					...run,
					status: frame.error !== undefined ? "failed" : run.warned ? "warned" : "done",
					error: frame.error,
				}));
				break;
			case "bye":
				if (this.#phase !== "ended") this.#movedTo = frame.next ?? null;
				this.#end(frame.reason);
				return; // #end already committed
			case "error":
				if (frame.resync) {
					// The host dropped this guest but the relay link is intact. A hello
					// still awaiting its welcome is retried by the welcome timer.
					if (this.#phase === "ended" || this.#welcomeTimer !== null) break;
					this.#rejoin(frame.message);
					return; // #rejoin or #end already committed
				}
				if (!this.#welcomed) {
					// Pre-welcome errors are the host's targeted reply to our
					// hello (e.g. protocol mismatch): no welcome will follow.
					// End with the host's reason instead of waiting out the
					// welcome timeout.
					this.#end(frame.message);
					return; // #end already committed
				}
				this.#pushNotice("error", frame.message);
				break;
			default:
				// unknown frame type from a newer host — ignore
				break;
		}
		if (isCoalescable(frame)) this.#scheduleCommit();
		else this.#commit();
	}

	/**
	 * Drops progress/lifecycle payloads of agents the host no longer lists.
	 * A key missing from this `agents` frame is pruned when it was already
	 * missing from the previous one; the one-frame grace covers progress that
	 * outran its agent's registration.
	 */
	#pruneBusMaps(): void {
		if (this.#progress.size === 0 && this.#lifecycle.size === 0) {
			this.#unlistedBusIds.clear();
			return;
		}
		const listed = new Set<string>();
		for (const agent of this.#agents) listed.add(agent.id);
		const previouslyUnlisted = this.#unlistedBusIds;
		const unlisted = new Set<string>();
		const prune = <V>(map: ReadonlyMap<string, V>): ReadonlyMap<string, V> => {
			let kept: Map<string, V> | null = null;
			for (const [id, value] of map) {
				const drop = !listed.has(id) && previouslyUnlisted.has(id);
				if (!listed.has(id) && !drop) unlisted.add(id);
				if (drop && kept === null) {
					kept = new Map();
					for (const [keptId, keptValue] of map) {
						if (keptId === id) break;
						kept.set(keptId, keptValue);
					}
				} else if (!drop && kept !== null) {
					kept.set(id, value);
				}
			}
			return kept ?? map;
		};
		this.#progress = prune(this.#progress);
		this.#lifecycle = prune(this.#lifecycle);
		this.#unlistedBusIds = unlisted;
	}

	#appendEntry(entry: SessionEntry): void {
		const leafId = this.#leafId;
		// An entry that names an active leaf was filed beside the conversation, which stays where it is.
		if (leafId !== undefined) this.#leafId = "activeLeafId" in entry ? leafId : entry.id;
		if (this.#pendingSnapshot !== null) {
			this.#pendingSnapshot.live.push(entry);
			return;
		}
		this.#entries.push(entry);
		if (leafId === undefined || entry.parentId === leafId)
			this.#publishedEntries = [...this.#publishedEntries, entry];
		else if (this.#leafId !== leafId) this.#publishBranch();
	}

	/** Shows the branch the host is on; a leaf before the loaded tail is fetched first. */
	#publishBranch(): void {
		if (this.#pendingSnapshot !== null) return;
		const branch = this.#leafId === undefined ? undefined : branchEntries(this.#entries, this.#leafId);
		this.#publishedEntries = branch ?? [...this.#entries];
		if (!branch && this.#leafId !== undefined && this.#historyStart > 0) this.loadEarlier();
	}

	#applyEvent(event: Extract<HostFrame, { t: "event" }>["event"]): void {
		switch (event.type) {
			case "message_start":
			case "message_update":
				if (event.message.role === "assistant") {
					this.#stream = event.message;
					this.#streamDone = false;
				}
				break;
			case "message_end":
				if (event.message.role === "assistant") {
					this.#stream = event.message;
					this.#streamDone = true;
				}
				break;
			case "tool_execution_start": {
				const tool: ActiveTool = {
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					intent: event.intent,
					startedAt: Date.now(),
				};
				this.#activeTools = new Map(this.#activeTools).set(event.toolCallId, tool);
				break;
			}
			case "tool_execution_update": {
				const existing = this.#activeTools.get(event.toolCallId);
				const tool: ActiveTool = existing
					? { ...existing, partialResult: event.partialResult }
					: {
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							args: event.args,
							partialResult: event.partialResult,
							startedAt: Date.now(),
						};
				this.#activeTools = new Map(this.#activeTools).set(event.toolCallId, tool);
				break;
			}
			case "tool_execution_end": {
				const next = new Map(this.#activeTools);
				next.delete(event.toolCallId);
				this.#activeTools = next;
				break;
			}
			case "agent_start":
				this.#working = true;
				break;
			case "agent_end":
				this.#working = false;
				break;
			case "notice":
				this.#pushNotice(event.level, event.message);
				break;
			case "auto_retry_start":
				this.#pushNotice("info", `retry ${event.attempt}/${event.maxAttempts}: ${event.errorMessage}`);
				break;
			case "auto_retry_end":
				if (!event.success) this.#pushNotice("error", event.finalError ?? "retry failed");
				break;
			case "auto_compaction_start":
			case "auto_compaction_end": {
				const notice = compactionNotice(event, this.#compactionRecord ?? undefined);
				this.#compactionRecord = event.type === "auto_compaction_start" ? null : undefined;
				this.#pushNotice(notice.level, notice.message, notice.compaction);
				break;
			}
			default:
				// turn_start/turn_end/thinking_level_changed/unknown — ignore
				break;
		}
	}

	#pushNotice(level: Notice["level"], message: string, compaction?: Notice["compaction"]): void {
		const notice: Notice = { id: ++this.#noticeSeq, level, message, at: Date.now(), compaction };
		const next = [...this.#notices, notice];
		if (next.length > MAX_NOTICES) next.splice(0, next.length - MAX_NOTICES);
		this.#notices = next;
	}

	#clearUiRequests(): void {
		this.#uiRequest = null;
		this.#uiRequestQueue = [];
	}

	#showNextUiRequest(): void {
		const [next, ...rest] = this.#uiRequestQueue;
		this.#uiRequest = next ?? null;
		this.#uiRequestQueue = rest;
	}

	#buildSnapshot(): GuestSnapshot {
		return {
			phase: this.#phase,
			endedReason: this.#endedReason,
			movedTo: this.#movedTo,
			header: this.#header,
			// Publish the cached array: identical reference until an
			// entry-mutating frame replaces it, so non-entry frames
			// (streaming updates, state, bus) don't invalidate entry-identity
			// consumers per token.
			entries: this.#publishedEntries,
			state: this.#state,
			agents: this.#agents,
			progress: this.#progress,
			lifecycle: this.#lifecycle,
			stream: this.#stream,
			streamDone: this.#streamDone,
			activeTools: this.#activeTools,
			working: this.#working,
			readOnly: this.#readOnly,
			uiRequest: this.#uiRequest,
			commands: this.#commands,
			panels: this.#queries && !this.#readOnly,
			commandRuns: this.#commandRuns,
			notices: this.#notices,
			history: { remaining: this.#historyStart, loading: this.#pendingHistory !== null, error: this.#historyError },
			loading: this.#pendingSnapshot && {
				received: this.#pendingSnapshot.entries.length,
				total: this.#pendingSnapshot.total,
			},
		};
	}

	/** Publishes on the next animation frame; a synchronous commit before then supersedes it. */
	#scheduleCommit(): void {
		if (this.#cancelFrameCommit !== null) return;
		this.#cancelFrameCommit = scheduleFrame(() => {
			this.#cancelFrameCommit = null;
			this.#commit();
		});
	}

	#commit(): void {
		if (this.#cancelFrameCommit !== null) {
			this.#cancelFrameCommit();
			this.#cancelFrameCommit = null;
		}
		this.#snapshot = this.#buildSnapshot();
		for (const listener of this.#listeners) listener();
	}
}
