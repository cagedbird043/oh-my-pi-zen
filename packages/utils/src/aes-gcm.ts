/**
 * AES-GCM sealing over WebCrypto (browser-safe). Sealed layout: `[12B IV][ciphertext+tag]`.
 */
import { asStrictBytes } from "./bytes";

const IV_LENGTH = 12;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** Encrypts `plaintext` under `key` with a fresh random IV. */
export async function sealBytes(key: CryptoKey, plaintext: Uint8Array): Promise<Uint8Array> {
	const iv = new Uint8Array(IV_LENGTH);
	crypto.getRandomValues(iv);
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, asStrictBytes(plaintext)),
	);
	const out = new Uint8Array(IV_LENGTH + ciphertext.byteLength);
	out.set(iv, 0);
	out.set(ciphertext, IV_LENGTH);
	return out;
}

/** Inverse of {@link sealBytes}. Throws on auth failure or malformed input. */
export async function openBytes(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
	if (data.byteLength <= IV_LENGTH) {
		throw new Error("Sealed frame too short");
	}
	const iv = asStrictBytes(data.subarray(0, IV_LENGTH));
	const ciphertext = asStrictBytes(data.subarray(IV_LENGTH));
	return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
}

/** Encrypts UTF-8 text using the shared frame layout. */
export function sealText(key: CryptoKey, text: string): Promise<Uint8Array> {
	return sealBytes(key, TEXT_ENCODER.encode(text));
}

/** Decrypts a UTF-8 text frame. */
export async function openText(key: CryptoKey, data: Uint8Array): Promise<string> {
	return TEXT_DECODER.decode(await openBytes(key, data));
}
