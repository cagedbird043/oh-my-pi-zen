/**
 * AES-256-GCM sealing for collab frames (browser-safe vendored mirror of
 * `@oh-my-pi/pi-coding-agent/src/collab/crypto.ts` — WebCrypto only).
 *
 * The room key lives only in the link fragment; the relay sees opaque bytes.
 * Sealed layout: `[12B IV][ciphertext+tag]`.
 */
import { openBytes, sealText } from "@oh-my-pi/pi-utils/aes-gcm";
import { asStrictBytes } from "@oh-my-pi/pi-utils/bytes";
import type { WireFrame } from "@oh-my-pi/pi-wire";
import { decodeCollabPayload } from "@oh-my-pi/pi-wire/collab-compression";

const AES_ALGORITHM = "AES-GCM";
const KEY_LENGTH = 32;

export function generateRoomKey(): Uint8Array {
	const key = new Uint8Array(KEY_LENGTH);
	crypto.getRandomValues(key);
	return key;
}

export function importRoomKey(raw: Uint8Array): Promise<CryptoKey> {
	if (raw.byteLength !== KEY_LENGTH) {
		throw new Error(`Room key must be ${KEY_LENGTH} bytes, got ${raw.byteLength}`);
	}
	return crypto.subtle.importKey("raw", asStrictBytes(raw), AES_ALGORITHM, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, frame: WireFrame): Promise<Uint8Array> {
	return sealText(key, JSON.stringify(frame));
}

/** Inverse of {@link seal}. Throws on auth failure or malformed input. */
export async function open(key: CryptoKey, data: Uint8Array): Promise<WireFrame> {
	const plaintext = await openBytes(key, data);
	return JSON.parse(await decodeCollabPayload(plaintext)) as WireFrame;
}
