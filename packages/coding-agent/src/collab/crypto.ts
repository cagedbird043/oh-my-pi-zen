/**
 * AES-256-GCM sealing for collab frames.
 *
 * The room key lives only in the link fragment; the relay sees opaque bytes.
 * Sealed layout: `[12B IV][ciphertext+tag]`.
 */
import { asStrictBytes } from "@oh-my-pi/pi-utils";
import { openBytes, sealBytes } from "@oh-my-pi/pi-utils/aes-gcm";
import { ROOM_KEY_BYTES, WRITE_TOKEN_BYTES } from "@oh-my-pi/pi-wire";
import { decodeCollabPayload, encodeCollabPayload } from "@oh-my-pi/pi-wire/collab-compression";
import type { CollabFrame } from "./protocol";

const AES_ALGORITHM = "AES-GCM";

export function generateRoomKey(): Uint8Array {
	const key = new Uint8Array(ROOM_KEY_BYTES);
	crypto.getRandomValues(key);
	return key;
}

export function generateWriteToken(): Uint8Array {
	const token = new Uint8Array(WRITE_TOKEN_BYTES);
	crypto.getRandomValues(token);
	return token;
}

export function importRoomKey(raw: Uint8Array): Promise<CryptoKey> {
	if (raw.byteLength !== ROOM_KEY_BYTES) {
		throw new Error(`Room key must be ${ROOM_KEY_BYTES} bytes, got ${raw.byteLength}`);
	}
	return crypto.subtle.importKey("raw", asStrictBytes(raw), AES_ALGORITHM, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, frame: CollabFrame): Promise<Uint8Array> {
	return sealSerialized(key, JSON.stringify(frame));
}

export async function sealSerialized(key: CryptoKey, frame: string, deflate = false): Promise<Uint8Array> {
	return sealBytes(key, await encodeCollabPayload(frame, deflate));
}

/** Inverse of {@link seal}. Throws on auth failure or malformed input. */
export async function open(key: CryptoKey, data: Uint8Array): Promise<CollabFrame> {
	return JSON.parse(await decodeCollabPayload(await openBytes(key, data))) as CollabFrame;
}
