/** Contract: what a browser's push service and the browser itself accept, per RFC 8291 and RFC 8292. */
import { afterEach, expect, it, spyOn, vi } from "bun:test";
import { encryptPush, generateVapidKeys, sendPush } from "@oh-my-pi/pi-coding-agent/collab/devices/web-push";
import { asStrictBytes } from "@oh-my-pi/pi-utils";
import { decodeBase64Url, encodeBase64Url } from "@oh-my-pi/pi-wire";

const decode = (text: string): Uint8Array<ArrayBuffer> => asStrictBytes(decodeBase64Url(text)!);
// RFC 8291 section 5 and appendix A.
const RECEIVER = {
	p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
	auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const SENDER_POINT = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";

afterEach(() => {
	vi.restoreAllMocks();
});

it("encrypts the RFC 8291 example to the published bytes", async () => {
	const curve = { name: "ECDH", namedCurve: "P-256" };
	const point = decode(SENDER_POINT);
	const sender: CryptoKeyPair = {
		publicKey: await crypto.subtle.importKey("raw", point, curve, true, []),
		privateKey: await crypto.subtle.importKey(
			"jwk",
			{
				kty: "EC",
				crv: "P-256",
				d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
				x: encodeBase64Url(point.subarray(1, 33)),
				y: encodeBase64Url(point.subarray(33)),
			},
			curve,
			false,
			["deriveBits"],
		),
	};
	const text = new TextEncoder().encode("When I grow up, I want to be a watermelon");
	expect(encodeBase64Url(await encryptPush(text, RECEIVER, sender, decode("DGv6ra1nlYgDCS1FRnbzlw")))).toBe(
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
	);
});

it("signs each request for the push service it goes to", async () => {
	const vapid = await generateVapidKeys();
	const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 201 }));
	const endpoint = "https://push.example:8443/send/abc";
	expect(await sendPush({ endpoint, keys: RECEIVER }, "{}", vapid, { ttlSeconds: 60 })).toBe("sent");
	const headers = new Headers(fetched.mock.calls[0]![1]!.headers);
	const [, token, publicKey] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.get("Authorization")!)!;
	expect(publicKey).toBe(vapid.publicKey);
	const [head, claims, signature] = token!.split(".");
	const { aud, exp } = JSON.parse(new TextDecoder().decode(decode(claims!))) as { aud: string; exp: number };
	expect(aud).toBe("https://push.example:8443");
	// Push services refuse a token valid for more than a day.
	expect(exp - Date.now() / 1000).toBeLessThan(24 * 60 * 60);
	const algorithm = { name: "ECDSA", namedCurve: "P-256" };
	const key = await crypto.subtle.importKey("raw", decode(publicKey!), algorithm, false, ["verify"]);
	const signed = new TextEncoder().encode(`${head}.${claims}`);
	expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, decode(signature!), signed)).toBe(true);
});

it("tells a dropped subscription from a refusal, and never sends in the clear", async () => {
	const vapid = await generateVapidKeys();
	const subscription = { endpoint: "https://push.example/x", keys: RECEIVER };
	const fetched = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 410 }));
	expect(await sendPush(subscription, "{}", vapid, { ttlSeconds: 60 })).toBe("gone");
	fetched.mockResolvedValue(new Response("bad  key", { status: 403 }));
	await expect(sendPush(subscription, "{}", vapid, { ttlSeconds: 60 })).rejects.toThrow("HTTP 403: bad key");
	fetched.mockClear();
	const plain = { ...subscription, endpoint: "http://push.example/x" };
	await expect(sendPush(plain, "{}", vapid, { ttlSeconds: 60 })).rejects.toThrow("not https");
	expect(fetched).not.toHaveBeenCalled();
});
