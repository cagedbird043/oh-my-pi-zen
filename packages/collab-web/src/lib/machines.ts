/**
 * The machines this browser is paired with. Each has a room of its own (`collab-devices.ts` in pi-wire) that lists the
 * machine's live sessions and hands out their links; its link is this browser's credential and stays in local storage.
 */
import {
	COLLAB_OPEN_PREFIX,
	COLLAB_PAIR_PREFIX,
	COLLAB_UNPAIRED_REASON,
	type CollabDeviceSession,
	type CollabPushSubscription,
	type GuestFrame,
	type HostFrame,
	type ParsedCollabLink,
} from "@oh-my-pi/pi-wire";
import { importRoomKey } from "./codec";
import { parseCollabLink } from "./link";
import { CollabSocket } from "./socket";

const STORAGE_KEY = "omp.collab.machines";
const REPLY_TIMEOUT_MS = 20_000;
const FORGET_TIMEOUT_MS = 5_000;

export interface Machine {
	/** Its room id. */
	id: string;
	name: string;
	link: string;
}

/** What a link or address fragment leads to. */
export type Destination =
	| { kind: "pair"; link: string }
	| { kind: "open"; machineId: string; instanceId: string }
	| { kind: "session"; link: string };

/** @param text a pasted link, or the page's own fragment. */
export function destinationOf(text: string): Destination {
	const target = /^https?:\/\/[^#]*#(.*)$/s.exec(text)?.[1] ?? text;
	if (target.startsWith(COLLAB_PAIR_PREFIX)) return { kind: "pair", link: target.slice(COLLAB_PAIR_PREFIX.length) };
	if (target.startsWith(COLLAB_OPEN_PREFIX)) {
		const [machineId = "", instanceId = ""] = target.slice(COLLAB_OPEN_PREFIX.length).split("/");
		return { kind: "open", machineId, instanceId };
	}
	return { kind: "session", link: text };
}

function isMachine(value: unknown): value is Machine {
	if (typeof value !== "object" || value === null) return false;
	const { id, name, link } = value as Partial<Record<keyof Machine, unknown>>;
	return typeof id === "string" && typeof name === "string" && typeof link === "string";
}

export function loadMachines(): Machine[] {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
		return Array.isArray(stored) ? stored.filter(isMachine) : [];
	} catch {
		return [];
	}
}

/** @throws Error when this browser keeps no data, so the pairing would be lost. */
export function saveMachines(machines: readonly Machine[]): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(machines));
	} catch {
		throw new Error("This browser does not keep data for this page (a private window?), so it cannot stay paired.");
	}
}

function parseLink(link: string): ParsedCollabLink {
	const parsed = parseCollabLink(link);
	if ("error" in parsed) throw new Error(parsed.error);
	return parsed;
}

/** Uses up a pairing link. The machine is saved before it is returned. */
export async function pairMachine(link: string, deviceName: string): Promise<Machine> {
	const { wsUrl, key } = parseLink(link);
	// Before the link is spent.
	saveMachines(loadMachines());
	const socket = new CollabSocket({ wsUrl, role: "guest", key: importRoomKey(key) });
	const paired = Promise.withResolvers<{ machine: string; link: string }>();
	const timer = setTimeout(() => paired.reject(new Error("The machine did not answer. Try again.")), REPLY_TIMEOUT_MS);
	socket.onOpen = () => socket.send({ t: "device-pair", name: deviceName });
	socket.onFrame = frame => {
		if (frame.t === "device-paired") paired.resolve(frame);
		else if (frame.t === "error") paired.reject(new Error(frame.message));
		else if (frame.t === "bye") paired.reject(new Error(`Not paired: ${frame.reason}.`));
	};
	socket.onClose = (_reason, willReconnect) => {
		if (!willReconnect)
			paired.reject(new Error("This pairing link was used or has expired. Run /collab pair for a new one."));
	};
	socket.connect();
	try {
		const { machine: name, link: deviceLink } = await paired.promise;
		const machine = { id: parseLink(deviceLink).roomId, name, link: deviceLink };
		saveMachines([...loadMachines(), machine]);
		return machine;
	} finally {
		clearTimeout(timer);
		socket.close();
	}
}

export interface MachineSnapshot {
	/** `offline`: no omp runs there, or the machine is off. */
	status: "connecting" | "online" | "offline";
	name: string;
	sessions: readonly CollabDeviceSession[];
	pushKey: string | null;
	push: boolean;
	/** The machine revoked this browser. */
	unpaired: boolean;
}

/** Follows one machine while its card is on screen. */
export class MachineClient {
	readonly #socket: CollabSocket;
	readonly #listeners = new Set<() => void>();
	readonly #replies = new Map<number, PromiseWithResolvers<{ link?: string }>>();
	#reqSeq = 0;
	#snapshot: MachineSnapshot;

	constructor(machine: Machine) {
		const { wsUrl, key } = parseLink(machine.link);
		this.#snapshot = {
			status: "connecting",
			name: machine.name,
			sessions: [],
			pushKey: null,
			push: false,
			unpaired: false,
		};
		this.#socket = new CollabSocket({ wsUrl, role: "guest", key: importRoomKey(key), awaitRoom: true });
		this.#socket.onOpen = () => this.#socket.send({ t: "device-hello" });
		this.#socket.onFrame = frame => this.#handle(frame);
		this.#socket.onClose = () => this.#lost();
	}

	connect(): void {
		this.#socket.connect();
	}

	/** Tries again now rather than when the retry is due, as when the page comes back to the front. */
	wake(): void {
		if (this.#snapshot.status === "online" && this.#socket.isOpen) return;
		this.#socket.close();
		this.#socket.connect();
	}

	close(): void {
		this.#socket.close();
	}

	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	};

	getSnapshot = (): MachineSnapshot => this.#snapshot;

	/** @returns the link that joins the session. */
	async open(instanceId: string): Promise<string> {
		const { link } = await this.#ask(reqId => ({ t: "device-open", reqId, instanceId }));
		if (!link) throw new Error("The machine sent no link.");
		return link;
	}

	async setPush(subscription: CollabPushSubscription | null): Promise<void> {
		await this.#ask(reqId => ({ t: "device-push", reqId, subscription }));
		this.#update({ push: subscription !== null });
	}

	/** Has the machine revoke this browser too, if it can be reached. */
	async forget(): Promise<void> {
		if (this.#snapshot.status !== "online") return;
		const revoked = Promise.withResolvers<void>();
		const unsubscribe = this.subscribe(() => {
			if (this.#snapshot.unpaired) revoked.resolve();
		});
		const timer = setTimeout(revoked.resolve, FORGET_TIMEOUT_MS);
		this.#socket.send({ t: "device-forget" });
		await revoked.promise;
		clearTimeout(timer);
		unsubscribe();
	}

	#ask(frame: (reqId: number) => GuestFrame): Promise<{ link?: string }> {
		if (this.#snapshot.status !== "online") return Promise.reject(new Error("The machine is not reachable now."));
		const reqId = ++this.#reqSeq;
		const reply = Promise.withResolvers<{ link?: string }>();
		this.#replies.set(reqId, reply);
		const timer = setTimeout(() => reply.reject(new Error("The machine did not answer.")), REPLY_TIMEOUT_MS);
		this.#socket.send(frame(reqId));
		return reply.promise.finally(() => {
			clearTimeout(timer);
			this.#replies.delete(reqId);
		});
	}

	#handle(frame: HostFrame): void {
		switch (frame.t) {
			case "device-state":
				this.#update({
					status: "online",
					name: frame.machine,
					sessions: frame.sessions,
					pushKey: frame.pushKey,
					push: frame.push,
				});
				return;
			case "device-reply": {
				const reply = this.#replies.get(frame.reqId);
				if (frame.error) reply?.reject(new Error(frame.error));
				else reply?.resolve({ link: frame.link });
				return;
			}
			case "bye":
				this.#lost();
				if (frame.reason === COLLAB_UNPAIRED_REASON) this.#update({ unpaired: true });
				return;
		}
	}

	#lost(): void {
		for (const reply of this.#replies.values()) reply.reject(new Error("The connection to the machine was lost."));
		this.#update({ status: "offline", sessions: [] });
	}

	#update(change: Partial<MachineSnapshot>): void {
		this.#snapshot = { ...this.#snapshot, ...change };
		for (const listener of this.#listeners) listener();
	}
}
