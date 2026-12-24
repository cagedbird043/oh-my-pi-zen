/**
 * The rooms paired devices find this machine through, one per device. One omp process per machine serves them all;
 * when it exits, another takes over.
 */
import * as os from "node:os";
import { logger } from "@oh-my-pi/pi-utils";
import { type FileLockHandle, tryAcquireFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { COLLAB_UNPAIRED_REASON, type CollabDeviceSession, decodeBase64Url } from "@oh-my-pi/pi-wire";
import { shortenPath } from "../../utils/render-utils";
import { importRoomKey } from "../crypto";
import { type CollabFrame, formatCollabLink, parseCollabLink } from "../protocol";
import { listCollabHosts, resolveCollabHostLink } from "../registry";
import { CollabSocket } from "../relay-client";
import { type DeviceStore, deviceStorePath, type PairedDevice, removeDevice, setDevicePush } from "./store";
import { sendPush } from "./web-push";

/** How soon another process notices that the serving one is gone. */
const TAKEOVER_INTERVAL_MS = 3_000;
/** Refresh of the session list while a device looks at it. */
const LIST_INTERVAL_MS = 2_000;
const RETRY_ROOM_MS = 15_000;

function deviceKey(device: PairedDevice): Uint8Array {
	const key = decodeBase64Url(device.key);
	if (!key) throw new Error("invalid device key");
	return key;
}

/** The device's lasting link: its address and its credential. */
export function deviceLink(device: PairedDevice): string {
	return formatCollabLink(device.relayUrl, device.id, deviceKey(device));
}

/** Host-side socket for the room `link` names. */
export async function openHostSocket(link: string): Promise<CollabSocket> {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	return new CollabSocket({ wsUrl: parsed.wsUrl, role: "host", key: await importRoomKey(parsed.key) });
}

/** Says goodbye and closes once it is on its way. */
export async function closeHostSocket(socket: CollabSocket, reason: string): Promise<void> {
	socket.discardPendingSends();
	socket.send({ t: "bye", reason });
	await socket.flush();
	socket.close();
}

async function machineSessions(): Promise<CollabDeviceSession[]> {
	return (await listCollabHosts()).map(host => ({
		instanceId: host.instanceId,
		title: host.sessionName || "Untitled",
		cwd: shortenPath(host.cwd),
		busy: host.busy === true,
		input: host.inputRequired ? (host.inputKind ?? "dialog") : null,
		access: host.access,
		startedAt: host.startedAt,
	}));
}

interface LobbyStore {
	current(): DeviceStore | undefined;
	/** Reads the store again after this process changed it. */
	refresh(): Promise<void>;
}

/** One device's room. */
class DeviceRoom {
	readonly #device: PairedDevice;
	readonly #lobby: LobbyStore;
	readonly #peers = new Set<number>();
	#socket: CollabSocket | undefined;
	#listTimer: Timer | undefined;
	#retryTimer: Timer | undefined;
	#lastState = "";
	#closed = false;

	constructor(device: PairedDevice, lobby: LobbyStore) {
		this.#device = device;
		this.#lobby = lobby;
		void this.#open();
	}

	async #open(): Promise<void> {
		try {
			const socket = await openHostSocket(deviceLink(this.#device));
			if (this.#closed) return;
			this.#socket = socket;
			socket.onFrame = (frame, peer) => {
				if (socket.isServing(peer)) void this.#handle(frame, peer);
			};
			socket.onControl = message => {
				if (message.t === "peer-left") this.#leave(message.peer);
			};
			socket.onRoomRecreated = () => {
				this.#peers.clear();
				this.#watch();
			};
			socket.onClose = (reason, willReconnect) => {
				if (willReconnect || this.#closed) return;
				// The relay may still hold the room of a process that just died.
				logger.debug("collab device room closed", { reason });
				this.#peers.clear();
				this.#watch();
				this.#retry();
			};
			socket.connect();
		} catch (error) {
			logger.warn("collab device room failed", { error: String(error) });
			this.#retry();
		}
	}

	#retry(): void {
		if (this.#closed) return;
		clearTimeout(this.#retryTimer);
		this.#retryTimer = setTimeout(() => void this.#open(), RETRY_ROOM_MS);
	}

	#leave(peer: number): void {
		this.#peers.delete(peer);
		this.#watch();
	}

	/** Lists sessions only while a device is there to see them. */
	#watch(): void {
		if (this.#peers.size === 0) {
			clearInterval(this.#listTimer);
			this.#listTimer = undefined;
		} else this.#listTimer ??= setInterval(() => void this.sendState(), LIST_INTERVAL_MS);
	}

	/** @param force also when nothing changed, for a browser that has seen nothing yet. */
	async sendState(force = false): Promise<void> {
		const store = this.#lobby.current();
		const device = store?.devices.find(({ id }) => id === this.#device.id);
		if (!store || !device || this.#peers.size === 0) return;
		try {
			const frame: CollabFrame = {
				t: "device-state",
				machine: os.hostname(),
				pushKey: store.vapid.publicKey,
				push: device.push !== undefined,
				sessions: await machineSessions(),
			};
			const state = JSON.stringify(frame);
			if (!force && state === this.#lastState) return;
			this.#lastState = state;
			this.#socket?.send(frame);
		} catch (error) {
			logger.warn("collab sessions could not be listed for a device", { error: String(error) });
		}
	}

	async #handle(frame: CollabFrame, peer: number): Promise<void> {
		switch (frame.t) {
			case "device-hello":
				this.#peers.add(peer);
				this.#watch();
				await this.sendState(true);
				return;
			case "device-forget":
				await removeDevice(this.#device.id);
				await this.#lobby.refresh();
				return;
			case "device-open":
			case "device-push": {
				let reply: { link?: string; error?: string };
				try {
					reply =
						frame.t === "device-open" ? await this.#link(frame.instanceId) : await this.#push(frame.subscription);
				} catch (error) {
					reply = { error: error instanceof Error ? error.message : String(error) };
				}
				if (this.#socket?.isServing(peer))
					this.#socket.send({ t: "device-reply", reqId: frame.reqId, ...reply }, peer);
				return;
			}
		}
	}

	async #link(instanceId: string): Promise<{ link: string }> {
		const host = (await listCollabHosts()).find(candidate => candidate.instanceId === instanceId);
		if (!host) throw new Error("That session is no longer running.");
		const { url } = await resolveCollabHostLink(instanceId, host.access);
		return { link: url.slice(url.indexOf("#") + 1) };
	}

	async #push(subscription: PairedDevice["push"] | null): Promise<{ error?: string }> {
		if (subscription) {
			const vapid = this.#lobby.current()?.vapid;
			if (!vapid) throw new Error("This device is no longer paired.");
			// Only a subscription this machine can really reach is kept.
			const message = JSON.stringify({ kind: "test", machine: os.hostname() });
			if ((await sendPush(subscription, message, vapid, { ttlSeconds: 60 })) === "gone")
				throw new Error("The browser already dropped this subscription; try again.");
		}
		await setDevicePush(this.#device.id, subscription ?? undefined);
		await this.#lobby.refresh();
		return {};
	}

	async close(reason: string): Promise<void> {
		this.#closed = true;
		clearInterval(this.#listTimer);
		clearTimeout(this.#retryTimer);
		const socket = this.#socket;
		this.#socket = undefined;
		if (socket) await closeHostSocket(socket, reason);
	}
}

export class DeviceLobby {
	readonly #rooms = new Map<string, DeviceRoom>();
	readonly #lobby: LobbyStore;
	#store: DeviceStore | undefined;
	#lease: FileLockHandle | undefined;
	#takeoverTimer: Timer | undefined;

	/** @param refresh reads the store again and calls {@link update}. */
	constructor(refresh: () => Promise<void>) {
		this.#lobby = { current: () => this.#store, refresh };
	}

	/** Serves the devices of `store`, if this process leads or no other does. */
	update(store: DeviceStore | undefined): void {
		this.#store = store;
		if (!store?.devices.length) {
			void this.stop(COLLAB_UNPAIRED_REASON);
			return;
		}
		this.#lead();
	}

	#lead(): void {
		if (!this.#lease) {
			this.#lease = tryAcquireFileLock(`${deviceStorePath()}.lobby`) ?? undefined;
			if (!this.#lease) {
				this.#takeoverTimer ??= setInterval(() => this.#lead(), TAKEOVER_INTERVAL_MS);
				this.#takeoverTimer.unref();
				return;
			}
		}
		clearInterval(this.#takeoverTimer);
		this.#takeoverTimer = undefined;
		const devices = new Map(this.#store?.devices.map(device => [device.id, device]));
		for (const [id, room] of this.#rooms) {
			if (devices.has(id)) void room.sendState();
			else {
				this.#rooms.delete(id);
				void room.close(COLLAB_UNPAIRED_REASON);
			}
		}
		for (const [id, device] of devices) {
			if (!this.#rooms.has(id)) this.#rooms.set(id, new DeviceRoom(device, this.#lobby));
		}
	}

	async stop(reason: string): Promise<void> {
		clearInterval(this.#takeoverTimer);
		this.#takeoverTimer = undefined;
		const rooms = [...this.#rooms.values()];
		this.#rooms.clear();
		const lease = this.#lease;
		this.#lease = undefined;
		await Promise.allSettled(rooms.map(room => room.close(reason)));
		// The next process may take the rooms only once they are free on the relay.
		lease?.release();
	}
}
