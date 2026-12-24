/**
 * Paired devices: a browser that keeps a room of its own on this machine, and through it finds the machine's live
 * sessions. The host side of a device room is whichever omp process on the machine leads; the relay sees only another
 * end-to-end encrypted room.
 *
 * A pairing link opens a short-lived room that answers one `device-pair` with the device's lasting link. That link's
 * key is the device's credential: the host revokes a device by forgetting its room.
 */

/** A live session on the machine, as a device lists it. */
export interface CollabDeviceSession {
	/** The omp process; stays while it switches sessions. */
	instanceId: string;
	title: string;
	cwd: string;
	busy: boolean;
	/** What it waits for a person to answer. */
	input: "approval" | "ask" | "dialog" | null;
	access: "view" | "control";
	startedAt: number;
}

/** A browser's Web Push subscription (`PushSubscription.toJSON()`). */
export interface CollabPushSubscription {
	endpoint: string;
	keys: { p256dh: string; auth: string };
}

/** The payload of a push message; encrypted for the browser, so the push service cannot read it. */
export interface CollabPushMessage {
	kind: "test" | "done" | "error" | "input";
	machine: string;
	title?: string;
	instanceId?: string;
}

export type CollabDeviceGuestFrame =
	| { t: "device-pair"; name: string }
	| { t: "device-hello" }
	| { t: "device-open"; reqId: number; instanceId: string }
	/** Revoke this device. */
	| { t: "device-forget" }
	/** Null turns notifications off. */
	| { t: "device-push"; reqId: number; subscription: CollabPushSubscription | null };

export type CollabDeviceHostFrame =
	| { t: "device-paired"; machine: string; link: string }
	| {
			t: "device-state";
			machine: string;
			/** The machine's VAPID public key, base64url. */
			pushKey: string;
			/** Whether this device gets notifications. */
			push: boolean;
			sessions: CollabDeviceSession[];
	  }
	/** `link` answers `device-open`; a `device-push` without `error` worked. */
	| { t: "device-reply"; reqId: number; link?: string; error?: string };

/** Fragment prefix of a pairing link: `https://web/#pair/<collab link>`. */
export const COLLAB_PAIR_PREFIX = "pair/";
/** `bye` reason of a revoked device's room: the browser forgets the machine. */
export const COLLAB_UNPAIRED_REASON = "unpaired";
/** Fragment prefix of a notification's target: `#open/<device room id>/<instance id>`. */
export const COLLAB_OPEN_PREFIX = "open/";
