/** Notifications from a paired machine. Each machine gets a service worker scope of its own: a scope holds one subscription. */
import { type CollabPushSubscription, decodeBase64Url } from "@oh-my-pi/pi-wire";

function scopeOf(machineId: string): string {
	return new URL(`push/${machineId}/`, document.baseURI).pathname;
}

function toBase64Url(buffer: ArrayBuffer | null): string {
	return new Uint8Array(buffer ?? new ArrayBuffer(0)).toBase64({ alphabet: "base64url", omitPadding: true });
}

async function activated(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
	const worker = registration.installing ?? registration.waiting;
	if (!registration.active && worker) {
		const active = Promise.withResolvers<void>();
		worker.addEventListener("statechange", () => {
			if (worker.state === "activated") active.resolve();
			else if (worker.state === "redundant") active.reject(new Error("The notification service could not start."));
		});
		await active.promise;
	}
	return registration;
}

/**
 * Asks for permission, so call it from a click.
 * @throws Error saying what stands in the way.
 */
export async function subscribePush(machineId: string, pushKey: string): Promise<CollabPushSubscription> {
	if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
		throw new Error(
			/iPhone|iPad/.test(navigator.userAgent)
				? "On an iPhone or iPad, first add this page to the Home Screen, open it from there and pair it."
				: "This browser has no notifications for this page.",
		);
	}
	if ((await Notification.requestPermission()) !== "granted")
		throw new Error("Notifications are blocked. Allow them for this site in the browser's settings.");
	const key = decodeBase64Url(pushKey);
	if (!key) throw new Error("The machine sent an invalid key.");
	const registration = await activated(
		await navigator.serviceWorker.register(new URL("sw.js", document.baseURI), { scope: scopeOf(machineId) }),
	);
	// One made with another key cannot be changed, only replaced.
	await (await registration.pushManager.getSubscription())?.unsubscribe();
	const subscription = await registration.pushManager.subscribe({
		userVisibleOnly: true,
		applicationServerKey: new Uint8Array(key),
	});
	return {
		endpoint: subscription.endpoint,
		keys: { p256dh: toBase64Url(subscription.getKey("p256dh")), auth: toBase64Url(subscription.getKey("auth")) },
	};
}

export async function unsubscribePush(machineId: string): Promise<void> {
	if (!("serviceWorker" in navigator)) return;
	const registration = await navigator.serviceWorker.getRegistration(scopeOf(machineId));
	// A page inside no scope of ours may get another registration back.
	if (registration && new URL(registration.scope).pathname === scopeOf(machineId)) await registration.unregister();
}
