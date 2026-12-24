/** Browsers paired with this machine, in one owner-only file every omp process and profile shares. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import { getBaseConfigRoot, isEnoent, logger } from "@oh-my-pi/pi-utils";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { encodeBase64Url, generateRoomId } from "@oh-my-pi/pi-wire";
import { writeFileAtomically } from "../../utils/atomic-file";
import { generateRoomKey } from "../crypto";
import { generateVapidKeys, type VapidKeys } from "./web-push";

const PushSubscriptionShape = type({
	"+": "delete",
	endpoint: "string > 0",
	keys: { "+": "delete", p256dh: "string > 0", auth: "string > 0" },
});
const DeviceShape = type({
	"+": "delete",
	id: "string > 0",
	name: "string",
	/** Base64url room key: the device's credential. */
	key: "string > 0",
	relayUrl: "string > 0",
	createdAt: "number",
	"push?": PushSubscriptionShape,
});
const StoreShape = type({
	"+": "delete",
	vapid: { "+": "delete", publicKey: "string > 0", privateKey: "string > 0" },
	devices: DeviceShape.array(),
});

export type PairedDevice = typeof DeviceShape.infer;
export interface DeviceStore {
	vapid: VapidKeys;
	devices: PairedDevice[];
}

export function deviceStorePath(): string {
	return path.join(getBaseConfigRoot(), "collab-devices.json");
}

/** Undefined before the first pairing, and for a file this version cannot read. */
export async function readDeviceStore(): Promise<DeviceStore | undefined> {
	const file = deviceStorePath();
	let raw: unknown;
	try {
		raw = await Bun.file(file).json();
	} catch (error) {
		if (!isEnoent(error)) logger.warn("Paired collab devices could not be read", { file, error: String(error) });
		return undefined;
	}
	const store = StoreShape(raw);
	if (!(store instanceof type.errors)) return store;
	logger.warn("Paired collab devices file is invalid", { file, error: store.summary });
	return undefined;
}

async function changeStore<T>(change: (store: DeviceStore) => T): Promise<T> {
	const file = deviceStorePath();
	await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	return withFileLock(file, async () => {
		const existing = await readDeviceStore();
		// Replacing an unreadable file would silently revoke every device in it.
		if (!existing && (await Bun.file(file).exists())) throw new Error(`${file} is damaged; fix or delete it first`);
		const store = existing ?? { vapid: await generateVapidKeys(), devices: [] };
		const result = change(store);
		await writeFileAtomically(file, `${JSON.stringify(store, null, "\t")}\n`);
		return result;
	});
}

export function addDevice(name: string, relayUrl: string): Promise<PairedDevice> {
	return changeStore(store => {
		const device: PairedDevice = {
			id: generateRoomId(),
			name,
			key: encodeBase64Url(generateRoomKey()),
			relayUrl,
			createdAt: Date.now(),
		};
		store.devices.push(device);
		return device;
	});
}

export function removeDevice(id: string): Promise<void> {
	return changeStore(store => {
		store.devices = store.devices.filter(device => device.id !== id);
	});
}

/** Sets or, without `push`, clears a device's subscription; a device revoked meanwhile stays gone. */
export function setDevicePush(id: string, push: PairedDevice["push"]): Promise<void> {
	return changeStore(store => {
		const device = store.devices.find(candidate => candidate.id === id);
		if (!device) return;
		if (push) device.push = push;
		else delete device.push;
	});
}
