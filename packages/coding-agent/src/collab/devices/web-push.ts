/**
 * Web Push sent straight from this machine to a browser's push service: VAPID (RFC 8292) proves the sender, and the
 * payload is encrypted for the browser (RFC 8291, `aes128gcm`), so no server of ours is involved and the push service
 * learns only that something was sent.
 */
import { asStrictBytes } from "@oh-my-pi/pi-utils";
import { type CollabPushSubscription, decodeBase64Url, encodeBase64Url } from "@oh-my-pi/pi-wire";

/** Base64url: the uncompressed P-256 point, and the private scalar. */
export interface VapidKeys {
	publicKey: string;
	privateKey: string;
}

const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const SIGNING = { name: "ECDSA", namedCurve: "P-256" } as const;
const RECORD_SIZE = 4096;
const TOKEN_LIFETIME_S = 12 * 60 * 60;
/** How push services reach the sender's operator. */
const VAPID_SUBJECT = "https://github.com/cagedbird043/oh-my-pi-zen";
const SEND_TIMEOUT_MS = 15_000;
const utf8 = new TextEncoder();

export async function generateVapidKeys(): Promise<VapidKeys> {
	const pair = await crypto.subtle.generateKey(SIGNING, true, ["sign", "verify"]);
	const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
	const point = await crypto.subtle.exportKey("raw", pair.publicKey);
	return { publicKey: encodeBase64Url(new Uint8Array(point)), privateKey: d! };
}

function decode(text: string): Uint8Array<ArrayBuffer> {
	const bytes = decodeBase64Url(text.replace(/=+$/, ""));
	if (!bytes) throw new Error("The browser sent a malformed push key.");
	return asStrictBytes(bytes);
}

function concat(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	let length = 0;
	for (const part of parts) length += part.length;
	const out = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

async function derive(
	secret: Uint8Array<ArrayBuffer>,
	salt: Uint8Array<ArrayBuffer>,
	info: Uint8Array<ArrayBuffer>,
	bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
	const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
	return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** One `aes128gcm` record for `keys`; `sender` and `salt` are fresh per message. */
export async function encryptPush(
	payload: Uint8Array,
	keys: CollabPushSubscription["keys"],
	sender: CryptoKeyPair,
	salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
	const receiverPoint = decode(keys.p256dh);
	const senderPoint = new Uint8Array(await crypto.subtle.exportKey("raw", sender.publicKey));
	const receiver = await crypto.subtle.importKey("raw", receiverPoint, CURVE, false, []);
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits({ name: "ECDH", public: receiver }, sender.privateKey, 256),
	);
	const input = await derive(
		shared,
		decode(keys.auth),
		concat(utf8.encode("WebPush: info\0"), receiverPoint, senderPoint),
		32,
	);
	const contentKey = await derive(input, salt, utf8.encode("Content-Encoding: aes128gcm\0"), 16);
	const nonce = await derive(input, salt, utf8.encode("Content-Encoding: nonce\0"), 12);
	const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
	// 0x02 delimits the last record.
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(payload, Uint8Array.of(2)));
	const header = new Uint8Array(21);
	header.set(salt);
	new DataView(header.buffer).setUint32(16, RECORD_SIZE);
	header[20] = senderPoint.length;
	return concat(header, senderPoint, new Uint8Array(sealed));
}

async function vapidToken(audience: string, vapid: VapidKeys, now: number): Promise<string> {
	const point = decode(vapid.publicKey);
	const key = await crypto.subtle.importKey(
		"jwk",
		{
			kty: "EC",
			crv: "P-256",
			d: vapid.privateKey,
			x: encodeBase64Url(point.subarray(1, 33)),
			y: encodeBase64Url(point.subarray(33, 65)),
		},
		SIGNING,
		false,
		["sign"],
	);
	const encode = (value: object): string => encodeBase64Url(utf8.encode(JSON.stringify(value)));
	const exp = Math.floor(now / 1000) + TOKEN_LIFETIME_S;
	const body = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({ aud: audience, exp, sub: VAPID_SUBJECT })}`;
	const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(body));
	return `${body}.${encodeBase64Url(new Uint8Array(signature))}`;
}

export interface PushOptions {
	/** Messages about the same thing: a newer one replaces one not delivered yet. At most 32 base64url characters. */
	topic?: string;
	urgent?: boolean;
	/** How long the push service keeps an undelivered message. */
	ttlSeconds: number;
}

/**
 * @returns `gone` when the browser dropped the subscription, which is then useless.
 * @throws Error when the push service refuses or cannot be reached.
 */
export async function sendPush(
	subscription: CollabPushSubscription,
	payload: string,
	vapid: VapidKeys,
	{ topic, urgent, ttlSeconds }: PushOptions,
): Promise<"sent" | "gone"> {
	const url = new URL(subscription.endpoint);
	if (url.protocol !== "https:") throw new Error("The browser sent a push address that is not https.");
	const sender = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const response = await fetch(url, {
		method: "POST",
		// The address comes from the device; it must not lead anywhere else.
		redirect: "error",
		signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
		headers: {
			Authorization: `vapid t=${await vapidToken(url.origin, vapid, Date.now())}, k=${vapid.publicKey}`,
			"Content-Encoding": "aes128gcm",
			"Content-Type": "application/octet-stream",
			TTL: String(ttlSeconds),
			Urgency: urgent ? "high" : "normal",
			...(topic ? { Topic: topic } : {}),
		},
		body: await encryptPush(utf8.encode(payload), subscription.keys, sender, salt),
	});
	if (response.ok) return "sent";
	if (response.status === 404 || response.status === 410) return "gone";
	const reason = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 200);
	throw new Error(`The push service refused it (HTTP ${response.status}${reason ? `: ${reason}` : ""}).`);
}
