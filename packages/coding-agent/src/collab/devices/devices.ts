/** Paired devices as one interactive omp process sees them: pairing, revoking, serving their rooms, notifying them. */
import * as fs from "node:fs";
import * as os from "node:os";
import { logger } from "@oh-my-pi/pi-utils";
import { COLLAB_PAIR_PREFIX, type CollabPushMessage } from "@oh-my-pi/pi-wire";
import { generateRoomKey } from "../crypto";
import { formatCollabWebLink, generateRoomId } from "../protocol";
import type { CollabSocket } from "../relay-client";
import { closeHostSocket, DeviceLobby, deviceLink, openHostSocket } from "./lobby";
import {
	addDevice,
	deviceStorePath,
	type DeviceStore,
	type PairedDevice,
	readDeviceStore,
	removeDevice,
	setDevicePush,
} from "./store";
import { sendPush } from "./web-push";

const STORE_POLL_MS = 3_000;
const PAIRING_TTL_MS = 10 * 60_000;
/** Someone at the terminal answers or prompts again sooner than this; then no phone needs to ring. */
const NOTIFY_DELAY_MS = 10_000;
const PUSH_TTL_S = 4 * 60 * 60;
const MAX_NAME_LENGTH = 60;
/** A push message holds 4 KB. */
const MAX_TITLE_LENGTH = 200;

export interface CollabDevicesOptions {
	/** This process's session, as a notification names it. */
	session(): { instanceId: string; title: string | undefined };
	/** Pairing began or ended for this machine, or a device lost its access. */
	onChange(change: { paired: boolean; revoked: boolean }): void;
	/** Calls `present` whenever someone uses this terminal, until the returned function is called. */
	watchPresence(present: () => void): () => void;
}

export class CollabDevices {
	readonly #options: CollabDevicesOptions;
	readonly #lobby = new DeviceLobby(() => this.refresh());
	#notice: { timer: Timer; unwatch: () => void } | undefined;
	#store: DeviceStore | undefined;
	#started = false;
	#loading: Promise<void> = Promise.resolve();
	#pairing: { socket: CollabSocket; timer: Timer } | undefined;
	readonly #reload = (): void => {
		this.#loading = this.#loading.then(() => this.#load());
	};

	constructor(options: CollabDevicesOptions) {
		this.#options = options;
	}

	get paired(): boolean {
		return (this.#store?.devices.length ?? 0) > 0;
	}

	get list(): readonly PairedDevice[] {
		return this.#store?.devices ?? [];
	}

	/** Follows the store from now on; every process on the machine learns of a pairing or revocation through it. */
	start(): Promise<void> {
		if (!this.#started) {
			this.#started = true;
			fs.watchFile(deviceStorePath(), { interval: STORE_POLL_MS, persistent: false }, this.#reload);
			this.#reload();
		}
		return this.#loading;
	}

	async #load(): Promise<void> {
		const before = this.#store?.devices ?? [];
		const store = await readDeviceStore();
		if (!this.#started) return;
		this.#store = store;
		this.#lobby.update(store);
		const devices = store?.devices ?? [];
		const revoked = before.some(({ id }) => !devices.some(device => device.id === id));
		if (revoked || before.length > 0 !== devices.length > 0)
			this.#options.onChange({ paired: devices.length > 0, revoked });
	}

	/** Re-reads the store now, instead of at the next poll. */
	refresh(): Promise<void> {
		this.#reload();
		return this.#loading;
	}

	/** Opens a room for one browser to pair through; a newer pairing link replaces it. */
	async pair(relayUrl: string, webUrl: string, onPaired: (device: PairedDevice) => void): Promise<string> {
		await this.start();
		this.#endPairing("replaced");
		const roomId = generateRoomId();
		const webLink = formatCollabWebLink(relayUrl, roomId, generateRoomKey(), undefined, webUrl);
		const socket = await openHostSocket(webLink);
		const opened = Promise.withResolvers<void>();
		const timer = setTimeout(() => this.#endPairing("this pairing link expired", socket), PAIRING_TTL_MS);
		timer.unref();
		this.#pairing = { socket, timer };
		socket.onOpen = opened.resolve;
		// Settles only the wait below; a room already open reconnects on its own.
		socket.onClose = reason => opened.reject(new Error(reason));
		let used = false;
		socket.onFrame = (frame, peer) => {
			if (frame.t !== "device-pair" || used) return;
			used = true;
			const name = frame.name.replace(/\p{C}/gu, "").trim().slice(0, MAX_NAME_LENGTH) || "Browser";
			addDevice(name, relayUrl)
				.then(async device => {
					socket.send({ t: "device-paired", machine: os.hostname(), link: deviceLink(device) }, peer);
					await socket.flush();
					await this.refresh();
					onPaired(device);
				})
				.catch((error: unknown) => {
					logger.warn("collab device pairing failed", { error: String(error) });
					socket.send({ t: "error", message: error instanceof Error ? error.message : String(error) }, peer);
				})
				.finally(() => this.#endPairing("paired", socket));
		};
		socket.connect();
		try {
			await opened.promise;
		} catch (error) {
			this.#endPairing("failed", socket);
			throw error;
		}
		return webLink.replace("#", `#${COLLAB_PAIR_PREFIX}`);
	}

	/** @param socket ends the pairing only while it still is this one. */
	#endPairing(reason: string, socket = this.#pairing?.socket): void {
		const pairing = this.#pairing;
		if (!pairing || pairing.socket !== socket) return;
		this.#pairing = undefined;
		clearTimeout(pairing.timer);
		void closeHostSocket(pairing.socket, reason);
	}

	async revoke(device: PairedDevice): Promise<void> {
		await this.start();
		await removeDevice(device.id);
		await this.refresh();
	}

	/** Tells devices with notifications on, unless someone uses the terminal or {@link cancelNotice} comes first. */
	notify(kind: "done" | "error" | "input"): void {
		if (!this.#store?.devices.some(device => device.push)) return;
		this.cancelNotice();
		const timer = setTimeout(() => {
			this.cancelNotice();
			void this.#send(kind);
		}, NOTIFY_DELAY_MS);
		timer.unref();
		this.#notice = { timer, unwatch: this.#options.watchPresence(() => this.cancelNotice()) };
	}

	cancelNotice(): void {
		const notice = this.#notice;
		if (!notice) return;
		this.#notice = undefined;
		clearTimeout(notice.timer);
		notice.unwatch();
	}

	async #send(kind: "done" | "error" | "input"): Promise<void> {
		const store = this.#store;
		if (!store) return;
		const { instanceId, title } = this.#options.session();
		const message: CollabPushMessage = {
			kind,
			machine: os.hostname(),
			title: title?.slice(0, MAX_TITLE_LENGTH),
			instanceId,
		};
		const payload = JSON.stringify(message);
		await Promise.all(
			store.devices.map(async ({ id, push }) => {
				if (!push) return;
				try {
					const options = { topic: instanceId, urgent: kind === "input", ttlSeconds: PUSH_TTL_S };
					if ((await sendPush(push, payload, store.vapid, options)) === "gone") await setDevicePush(id, undefined);
				} catch (error) {
					logger.warn("collab device notification failed", { error: String(error) });
				}
			}),
		);
	}

	async stop(): Promise<void> {
		this.#started = false;
		fs.unwatchFile(deviceStorePath(), this.#reload);
		this.cancelNotice();
		this.#endPairing("host exited");
		await this.#lobby.stop("host exited");
	}
}
