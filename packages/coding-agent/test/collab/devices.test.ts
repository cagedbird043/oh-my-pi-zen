/**
 * Contract: a pairing link pairs one browser; that browser's own room lists the machine's sessions and hands out their
 * links; one omp process serves it and another can take over; a revoked device's room closes for good.
 *
 * Runs against the relay this fork ships.
 */
import { afterEach, beforeEach, expect, it, type Mock, spyOn, vi } from "bun:test";
import * as os from "node:os";
import { importRoomKey } from "@oh-my-pi/pi-coding-agent/collab/crypto";
import { CollabDevices } from "@oh-my-pi/pi-coding-agent/collab/devices/devices";
import { DeviceLobby, deviceLink } from "@oh-my-pi/pi-coding-agent/collab/devices/lobby";
import {
	addDevice,
	type PairedDevice,
	readDeviceStore,
	setDevicePush,
} from "@oh-my-pi/pi-coding-agent/collab/devices/store";
import { type CollabFrame, parseCollabLink } from "@oh-my-pi/pi-coding-agent/collab/protocol";
import { type CollabHostSnapshot, publishCollabHost } from "@oh-my-pi/pi-coding-agent/collab/registry";
import { CollabSocket } from "@oh-my-pi/pi-coding-agent/collab/relay-client";
import { refreshDirsFromEnv, TempDir } from "@oh-my-pi/pi-utils";
import { type Relay, startRelay } from "../../../../zen/collab-relay/relay";

const INSTANCE = "0123456789abcdef";
const PUSH = {
	endpoint: "https://push.example/x",
	keys: {
		p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		auth: "BTBZMqHH6r4Tts7J_aSIgg",
	},
};

let home: TempDir;
let homedir: Mock<typeof os.homedir>;
let relay: Relay;
let relayUrl: string;
const cleanups: (() => unknown)[] = [];

beforeEach(() => {
	home = TempDir.createSync("@omp-collab-devices-");
	homedir = spyOn(os, "homedir").mockReturnValue(home.path());
	refreshDirsFromEnv();
	relay = startRelay({ log: () => {} });
	relayUrl = `ws://127.0.0.1:${relay.port}`;
});

afterEach(async () => {
	vi.useRealTimers();
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
	await relay.stop();
	vi.restoreAllMocks();
	homedir.mockRestore();
	refreshDirsFromEnv();
	await home.remove();
});

/** The browser's end of a room; `next` waits for the first frame of a kind, in order. */
class Browser {
	readonly socket: CollabSocket;
	readonly closed = Promise.withResolvers<string>();
	#frames: CollabFrame[] = [];
	#wake = Promise.withResolvers<void>();

	constructor(wsUrl: string, key: CryptoKey) {
		this.socket = new CollabSocket({ wsUrl, role: "guest", key });
		this.socket.onFrame = frame => {
			this.#frames.push(frame);
			this.#wake.resolve();
			this.#wake = Promise.withResolvers<void>();
		};
		this.socket.onClose = (reason, willReconnect) => {
			if (!willReconnect) this.closed.resolve(reason);
		};
	}

	static async join(link: string, first: CollabFrame): Promise<Browser> {
		const parsed = parseCollabLink(link.replace("#pair/", "#"));
		if ("error" in parsed) throw new Error(parsed.error);
		const browser = new Browser(parsed.wsUrl, await importRoomKey(parsed.key));
		cleanups.push(() => browser.socket.close());
		browser.socket.onOpen = () => void browser.socket.send(first);
		browser.socket.connect();
		return browser;
	}

	/** Joins a device's room, waiting for the host to open it as a paired browser does. */
	static async visit(device: PairedDevice): Promise<Browser> {
		const browser = await Browser.join(deviceLink(device), { t: "device-hello" });
		browser.socket.onClose = (reason, willReconnect) => {
			if (!willReconnect && reason === "no such room") setTimeout(() => browser.socket.connect(), 5);
		};
		return browser;
	}

	async next<T extends CollabFrame["t"]>(
		kind: T,
		accept: (frame: Extract<CollabFrame, { t: T }>) => boolean = () => true,
	): Promise<Extract<CollabFrame, { t: T }>> {
		for (;;) {
			const wake = this.#wake.promise;
			while (this.#frames.length > 0) {
				const frame = this.#frames.shift()!;
				if (frame.t === kind && accept(frame as Extract<CollabFrame, { t: T }>))
					return frame as Extract<CollabFrame, { t: T }>;
			}
			await wake;
		}
	}
}

function openDevices(
	changes: { paired: boolean; revoked: boolean }[] = [],
	watchPresence = (_present: () => void) => () => {},
): CollabDevices {
	const devices = new CollabDevices({
		session: () => ({ instanceId: INSTANCE, title: "Fix the build" }),
		onChange: change => changes.push(change),
		watchPresence,
	});
	cleanups.push(() => devices.stop());
	return devices;
}

async function publishSession(session: Partial<CollabHostSnapshot>): Promise<void> {
	const snapshot: CollabHostSnapshot = {
		instanceId: INSTANCE,
		generation: 1,
		pid: process.pid,
		sessionId: "s1",
		sessionName: "Fix the build",
		cwd: "/work",
		model: null,
		startedAt: 1,
		participants: 1,
		relayConnected: true,
		inputRequired: false,
		inputKind: null,
		busy: true,
		access: "control",
		...session,
	};
	const publication = await publishCollabHost(
		{ snapshot: () => snapshot, link: access => `https://collab.example/#${access}-link` },
		{ instanceId: snapshot.instanceId },
	);
	cleanups.push(() => publication.close());
}

it("pairs one browser per link, which then finds and opens the machine's sessions", async () => {
	await publishSession({ inputRequired: true, inputKind: "approval" });
	const changes: { paired: boolean; revoked: boolean }[] = [];
	const devices = openDevices(changes);
	const link = await devices.pair(relayUrl, "https://collab.example", () => {});
	expect(link).toStartWith("https://collab.example/#pair/");

	const browser = await Browser.join(link, { t: "device-pair", name: " My\u0007 phone " });
	const { link: lasting } = await browser.next("device-paired");
	await browser.next("bye");
	expect(devices.list.map(({ name }) => name)).toEqual(["My phone"]);
	expect(changes).toEqual([{ paired: true, revoked: false }]);

	// The link is spent: its room is gone, so nobody who saw it can pair too.
	const second = await Browser.join(link, { t: "device-pair", name: "thief" });
	expect(await second.closed.promise).toBe("no such room");

	const phone = await Browser.join(lasting, { t: "device-hello" });
	const { sessions } = await phone.next("device-state");
	expect(sessions).toEqual([
		{
			instanceId: INSTANCE,
			title: "Fix the build",
			cwd: "/work",
			busy: true,
			input: "approval",
			access: "control",
			startedAt: 1,
		},
	]);
	phone.socket.send({ t: "device-open", reqId: 1, instanceId: INSTANCE });
	expect(await phone.next("device-reply")).toEqual({ t: "device-reply", reqId: 1, link: "control-link" });
	phone.socket.send({ t: "device-open", reqId: 2, instanceId: "gone" });
	expect((await phone.next("device-reply")).error).toContain("no longer running");
});

it("closes a revoked device's room and leaves the others", async () => {
	const lost = await addDevice("lost", relayUrl);
	const kept = await addDevice("kept", relayUrl);
	const changes: { paired: boolean; revoked: boolean }[] = [];
	const devices = openDevices(changes);
	await devices.start();
	const [lostPhone, keptPhone] = await Promise.all([lost, kept].map(device => Browser.visit(device)));
	await Promise.all([lostPhone!.next("device-state"), keptPhone!.next("device-state")]);

	await devices.revoke(devices.list.find(({ id }) => id === lost.id)!);
	expect((await lostPhone!.next("bye")).reason).toBe("unpaired");
	expect(changes.at(-1)).toEqual({ paired: true, revoked: true });
	const back = await Browser.join(deviceLink(lost), { t: "device-hello" });
	expect(await back.closed.promise).toBe("no such room");
	keptPhone!.socket.send({ t: "device-open", reqId: 1, instanceId: "x" });
	await keptPhone!.next("device-reply");
});

it("hands the rooms to another process when the serving one exits", async () => {
	const device = await addDevice("phone", relayUrl);
	const store = await readDeviceStore();
	const first = new DeviceLobby(async () => {});
	const second = new DeviceLobby(async () => {});
	cleanups.push(() => second.stop("test over"));
	first.update(store);
	second.update(store);
	const before = await Browser.visit(device);
	await before.next("device-state");
	await first.stop("host exited");
	expect((await before.next("bye")).reason).toBe("host exited");
	second.update(store);
	const after = await Browser.visit(device);
	await after.next("device-state");
});

it("notifies a subscribed device unless someone is at the terminal, and drops a dead subscription", async () => {
	const device = await addDevice("phone", relayUrl);
	await setDevicePush(device.id, PUSH);
	let present = (): void => {};
	const devices = openDevices([], callback => {
		present = callback;
		return () => {};
	});
	await devices.start();
	const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 410 }));

	vi.useFakeTimers();
	devices.notify("done");
	present();
	vi.advanceTimersByTime(60_000);
	expect(fetched).not.toHaveBeenCalled();
	const cleared = Promise.withResolvers<void>();
	devices.notify("input");
	vi.advanceTimersByTime(60_000);
	vi.useRealTimers();
	const poll = setInterval(async () => {
		if (!(await readDeviceStore())?.devices[0]?.push) cleared.resolve();
	}, 10);
	await cleared.promise;
	clearInterval(poll);
	expect(fetched).toHaveBeenCalledTimes(1);
});
