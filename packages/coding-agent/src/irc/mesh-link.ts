/**
 * Instance side of the agent mesh (see `mesh-protocol.ts`): joins the
 * daemon's global room, mirrors its roster, sends messages to agents of other
 * omp instances (any project) and hands theirs to the local {@link IrcBus}.
 *
 * Bound to the interactive or RPC main session's settings by {@link bindAgentMesh};
 * without a daemon (or one lacking the `agents` module) the mesh stays empty
 * and every remote send fails with a clear receipt.
 */
import type { IrcDeliveryReceipt, IrcMessage } from "./irc-types";
import { isRecord, logger, toError, untilAborted } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../session/agent-session";
import { canonicalProjectDir, daemonClient } from "../daemon/client";
import type { DaemonClient, DaemonTunnel } from "../daemon/protocol";
import { openMeshTunnel } from "./mesh-stdio";
import { openSshMesh, type SshMeshTunnel } from "./ssh-mesh";
import { AgentRegistry, MAIN_AGENT_ID } from "../registry/agent-registry";
import { sessionFileBelongsToRoot } from "../registry/persisted-agents";
import { IrcBus } from "./bus";
import {
	AGENT_MESH_KIND,
	AGENT_MESH_VERSION,
	formatPeerAddress,
	lineReader,
	type MeshDown,
	type MeshPeer,
	type MeshSubagent,
	type MeshUp,
	type PeerAddress,
} from "./mesh-protocol";

/** Wakes one remote instance may cause here per {@link WAKE_WINDOW_MS}; beyond it, sends are refused. */
const WAKE_BUDGET = 20;
const WAKE_WINDOW_MS = 10 * 60_000;

/**
 * Per-peer wake budget. Bounds how long two instances can keep waking each
 * other unattended: ping-pong between models stops at the budget instead of
 * running forever. A person typing here attends the conversations this
 * instance took part in, so those peers' budgets start over.
 */
export class WakeBudget {
	readonly #wakes = new Map<number | string, number[]>();
	/** When this instance last messaged each peer. */
	readonly #sentTo = new Map<number | string, number>();

	/** Count one message from `pid`; false once its budget for the window is spent. */
	spend(pid: number | string, now = Date.now()): boolean {
		const recent = (this.#wakes.get(pid) ?? []).filter(at => now - at < WAKE_WINDOW_MS);
		if (recent.length >= WAKE_BUDGET) {
			this.#wakes.set(pid, recent);
			return false;
		}
		recent.push(now);
		this.#wakes.set(pid, recent);
		return true;
	}

	/** Record a message from this instance to `pid`. */
	sent(pid: number | string, now = Date.now()): void {
		this.#sentTo.set(pid, now);
	}

	/**
	 * User input arrived here: reset the budgets of peers this instance messaged
	 * within the window. A peer it never answered keeps its count.
	 */
	attended(now = Date.now()): void {
		for (const [pid, at] of this.#sentTo) {
			if (now - at < WAKE_WINDOW_MS) this.#wakes.delete(pid);
			else this.#sentTo.delete(pid);
		}
	}
}

const RECEIPT_TIMEOUT_MS = 40_000;
const REJOIN_DELAY_MS = 1_000;

/** A roster and its outstanding deliveries belong to exactly one transport. */
class MeshRoom {
	readonly peers = new Map<number, MeshPeer>();
	readonly pending = new Map<string, { resolve: (receipt: IrcDeliveryReceipt) => void; timer: NodeJS.Timeout }>();
	tunnel?: Pick<DaemonTunnel, "close"> & { send(data: string): void };

	constructor(readonly host?: string) {}

	key(pid: number): string | number {
		return this.host ? `${this.host}/${pid}` : pid;
	}

	emit(message: MeshUp): void {
		this.tunnel?.send(`${JSON.stringify(message)}\n`);
	}

	clear(reason: string): void {
		this.tunnel = undefined;
		this.peers.clear();
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.resolve({ to: "", outcome: "failed", error: reason });
		}
		this.pending.clear();
	}
}

/** The mesh link of this process. */
export class AgentMesh {
	readonly #projectDir: string;
	/** Canonical {@link #projectDir}, resolved on the first join. */
	#project: string | undefined;
	readonly #session: AgentSession;
	readonly #unsubscribeSession: (() => void)[];
	readonly #lifetime = new AbortController();
	#unsubscribeReconnect?: () => void;
	#unsubscribeRegistry?: () => void;
	#client: DaemonClient | undefined;
	readonly #local = new MeshRoom();
	readonly #remote = new Map<string, { room: MeshRoom; tunnel: SshMeshTunnel }>();
	readonly #peerListeners = new Set<() => void>();
	#lease: string | undefined;
	#joining: Promise<void> | undefined;
	readonly #wakes = new WakeBudget();
	#publishQueued = false;

	constructor(projectDir: string, session: AgentSession) {
		this.#projectDir = projectDir;
		this.#session = session;
		// A rename, a switch to another session or a `/move` changes what peers see of this instance.
		this.#unsubscribeSession = [
			session.sessionManager.onSessionNameChanged(() => this.#schedulePublish()),
			session.sessionManager.onLocationChanged(() => this.#schedulePublish()),
			session.registerSessionChangeCallback(() => this.#schedulePublish()),
		];
		this.#rejoin();
	}

	/** Canonical project directory this instance advertises; undefined until it first joins. */
	get project(): string | undefined {
		return this.#project;
	}

	/** Live instances in this project, or in every project with `allProjects`; this one excluded. */
	peers(options?: { allProjects?: boolean }): MeshPeer[] {
		return [...this.#local.peers.values()].filter(peer => options?.allProjects || peer.project === this.#project);
	}

	/** A passive lookup never initiates an SSH connection. */
	peer(pid: number, host?: string): MeshPeer | undefined {
		return (host ? this.#remote.get(host)?.room : this.#local)?.peers.get(pid);
	}

	onPeerLeave(listener: () => void): () => void {
		this.#peerListeners.add(listener);
		return () => this.#peerListeners.delete(listener);
	}

	#peerLeft(): void {
		for (const listener of this.#peerListeners) listener();
	}

	async sshPeers(host: string, signal?: AbortSignal): Promise<MeshPeer[]> {
		const room = await this.#sshRoom(host, signal);
		return [...room.peers.values()];
	}

	async #sshRoom(host: string, signal?: AbortSignal): Promise<MeshRoom> {
		signal?.throwIfAborted();
		this.#lifetime.signal.throwIfAborted();
		let link = this.#remote.get(host);
		if (!link) {
			const room = new MeshRoom(host);
			const tunnel = openSshMesh(
				host,
				(message, pid) => this.#onMessage(room, message, pid),
				(error, connected) => {
					this.#remote.delete(host);
					room.clear(`Delivery unconfirmed. ${error.message}`);
					if (!connected || this.#lifetime.signal.aborted) return;
					this.#peerLeft();
					// Repair an established return path once. Never replay a send or loop on failed auth.
					setTimeout(() => {
						if (this.#lifetime.signal.aborted || this.#remote.has(host)) return;
						void this.#sshRoom(host).catch(error =>
							logger.debug("SSH agent mesh reconnect failed", { host, error: toError(error).message }),
						);
					}, REJOIN_DELAY_MS).unref();
				},
			);
			room.tunnel = tunnel;
			link = { room, tunnel };
			this.#remote.set(host, link);
		}
		// Cancelling one caller must not tear down another caller's shared connection.
		await untilAborted(signal, link.tunnel.ready);
		return link.room;
	}

	/**
	 * Display name of a remote agent: its instance's session title in place of
	 * the pid (`<title>/<id>` for a subagent). Undefined while that instance has
	 * no title; messages still address {@link formatPeerAddress}.
	 */
	label(address: PeerAddress): string | undefined {
		const title = this.peer(address.pid, address.host)?.title;
		if (!title) return undefined;
		const label = address.id ? `${title}/${address.id}` : title;
		return address.host ? `${address.host}: ${label}` : label;
	}

	/** Deliver `body` from local agent `from` to a remote agent; resolves with the recipient's receipt. */
	async send(
		to: PeerAddress,
		{ from, body, progress }: IrcMessage,
		signal?: AbortSignal,
	): Promise<IrcDeliveryReceipt> {
		const address = formatPeerAddress(to);
		let room: MeshRoom;
		try {
			room = to.host ? await this.#sshRoom(to.host, signal) : this.#local;
		} catch (error) {
			signal?.throwIfAborted();
			return { to: address, outcome: "failed", error: toError(error).message };
		}
		// Once emitted, the message cannot be recalled. Keep tracking its receipt.
		signal?.throwIfAborted();
		if (!room.tunnel) return { to: address, outcome: "failed", error: "Not connected to the agent mesh." };
		if (!room.peers.has(to.pid)) {
			return {
				to: address,
				outcome: "failed",
				error: `No live omp instance with pid ${to.pid}${to.host ? ` on ${to.host}` : ""}.`,
			};
		}
		this.#wakes.sent(room.key(to.pid));
		const id = crypto.randomUUID();
		const { promise, resolve } = Promise.withResolvers<IrcDeliveryReceipt>();
		const timer = setTimeout(() => {
			if (room.pending.delete(id))
				resolve({ to: address, outcome: "failed", error: "Delivery unconfirmed (timed out)." });
		}, RECEIPT_TIMEOUT_MS);
		timer.unref();
		room.pending.set(id, {
			resolve: receipt => resolve({ ...receipt, to: address }),
			timer,
		});
		room.emit({
			t: "send",
			id,
			toPid: to.pid,
			to: to.id ?? MAIN_AGENT_ID,
			from,
			body,
			...(progress ? { progress } : {}),
		});
		return promise;
	}

	/** A person submitted input to this instance; see {@link WakeBudget.attended}. */
	noteUserInput(): void {
		this.#wakes.attended();
	}

	/** Leave the room and dispose subscriptions and pending deliveries. */
	stop(): void {
		this.#lifetime.abort();
		for (const unsubscribe of this.#unsubscribeSession) unsubscribe();
		this.#unsubscribeReconnect?.();
		this.#unsubscribeRegistry?.();
		for (const { tunnel } of this.#remote.values()) tunnel.close();
		this.#local.tunnel?.close();
		this.#clearConnection();
	}

	#clearConnection(): void {
		this.#local.clear("Agent mesh connection closed.");
		this.#peerLeft();
		const lease = this.#lease;
		this.#lease = undefined;
		if (lease) void this.#client?.release(lease).catch(() => {});
	}

	#rejoin(): void {
		if (this.#lifetime.signal.aborted || this.#joining || this.#local.tunnel) return;
		this.#joining = this.#connect()
			.catch(error => {
				logger.debug("agent mesh unavailable", { error: toError(error).message });
			})
			.finally(() => {
				this.#joining = undefined;
			});
	}

	async #connect(): Promise<void> {
		const signal = this.#lifetime.signal;
		this.#project ??= await canonicalProjectDir(this.#projectDir);
		if (signal.aborted) return;
		const client = await daemonClient();
		if (signal.aborted || client.welcome.caps[AGENT_MESH_KIND] !== AGENT_MESH_VERSION) return;
		if (!this.#client) {
			this.#client = client;
			// Leases and tunnels die with the daemon connection.
			this.#unsubscribeReconnect = client.onReconnect(() => {
				this.#local.tunnel?.close();
				this.#clearConnection();
				this.#rejoin();
			});
			this.#unsubscribeRegistry = AgentRegistry.global().onChange(event => {
				if (event.type !== "metadata_changed" && event.ref.kind !== "advisor") this.#schedulePublish();
			});
		}
		const { lease, tunnel } = await openMeshTunnel(client, signal);
		this.#lease = lease;
		if (signal.aborted) {
			tunnel.close();
			this.#clearConnection();
			return;
		}
		this.#local.tunnel = tunnel;
		tunnel.start(
			lineReader(message => {
				if (this.#local.tunnel === tunnel && isRecord(message))
					this.#onMessage(this.#local, message as unknown as MeshDown, process.pid);
			}),
			() => {
				if (this.#local.tunnel !== tunnel) return;
				this.#clearConnection();
				if (!signal.aborted) setTimeout(() => this.#rejoin(), REJOIN_DELAY_MS).unref();
			},
		);
		this.#publishState();
	}

	/** Publish state once per microtask, however many changes land in it. */
	#schedulePublish(): void {
		if (this.#publishQueued) return;
		this.#publishQueued = true;
		queueMicrotask(() => {
			this.#publishQueued = false;
			this.#publishState();
		});
	}

	#publishState(): void {
		const project = this.#project;
		if (!this.#local.tunnel || project === undefined) return;
		const registry = AgentRegistry.global();
		const main = registry.get(MAIN_AGENT_ID);
		const sessionManager = this.#session.sessionManager;
		// The live session, not the registry ref: `/resume`, `/new` and `/move` repoint it without re-registering.
		const sessionFile = sessionManager.getSessionFile() ?? null;
		const agents: MeshSubagent[] = [];
		if (sessionFile) {
			for (const ref of registry.list()) {
				if (ref.kind === "sub" && ref.sessionFile && sessionFileBelongsToRoot(ref.sessionFile, sessionFile)) {
					agents.push({ id: ref.id, status: ref.status, sessionFile: ref.sessionFile });
				}
			}
		}
		this.#local.emit({
			t: "state",
			state: {
				project,
				sessionFile,
				sessionId: sessionManager.getSessionId(),
				cwd: sessionManager.getCwd(),
				status: main?.status ?? "unknown",
				lastActivity: main?.lastActivity,
				agents,
				title: sessionManager.getSessionName(),
			},
		});
	}

	#onMessage(room: MeshRoom, message: MeshDown, self: number): void {
		switch (message.t) {
			case "roster":
				room.peers.clear();
				for (const peer of message.peers) if (peer.pid !== self) room.peers.set(peer.pid, peer);
				this.#peerLeft();
				return;
			case "peer":
				if (message.peer.pid !== self) room.peers.set(message.peer.pid, message.peer);
				return;
			case "receipt": {
				const pending = room.pending.get(message.id);
				if (!pending) return;
				room.pending.delete(message.id);
				clearTimeout(pending.timer);
				pending.resolve(message.receipt);
				return;
			}
			case "deliver":
				void this.#deliver(room, message);
				return;
		}
	}

	async #deliver(room: MeshRoom, message: Extract<MeshDown, { t: "deliver" }>): Promise<void> {
		const tunnel = room.tunnel;
		let receipt: IrcDeliveryReceipt;
		if (!message.progress && !this.#wakes.spend(room.key(message.fromPid))) {
			receipt = {
				to: message.to,
				outcome: "failed",
				error: `Refused: instance ${process.pid} accepts at most ${WAKE_BUDGET} messages per ${WAKE_WINDOW_MS / 60_000} minutes from one peer until its user types.`,
			};
		} else {
			const sender: PeerAddress = {
				host: room.host,
				pid: message.fromPid,
				...(message.from === MAIN_AGENT_ID ? {} : { id: message.from }),
			};
			const fromLabel = this.label(sender);
			try {
				receipt = await IrcBus.global().send({
					from: formatPeerAddress(sender),
					...(fromLabel ? { fromLabel } : {}),
					to: message.to,
					body: message.body,
					localOnly: true,
					...(message.progress ? { progress: true } : {}),
				});
			} catch (error) {
				receipt = { to: message.to, outcome: "failed", error: toError(error).message };
			}
		}
		if (room.tunnel === tunnel) room.emit({ t: "receipt", id: message.id, receipt });
	}
}
