/**
 * Contract: a large session snapshot is delivered as a small `welcome` frame
 * plus a train of `snapshot-chunk` frames, so the guest clears its 30s
 * first-welcome timeout long before the transcript arrives (#3144); and a
 * join that fails or is cancelled during activation leaves the local session
 * untouched.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { importRoomKey, seal } from "@oh-my-pi/pi-coding-agent/collab/crypto";
import { CollabGuestLink } from "@oh-my-pi/pi-coding-agent/collab/guest";
import {
	COLLAB_PROTO,
	type CollabFrame,
	packEnvelope,
	parseCollabLink,
	unpackEnvelope,
} from "@oh-my-pi/pi-coding-agent/collab/protocol";
import { CollabSocket } from "@oh-my-pi/pi-coding-agent/collab/relay-client";
import type { SessionEntry } from "@oh-my-pi/pi-coding-agent/session/session-entries";
import { openText } from "@oh-my-pi/pi-utils/aes-gcm";
import { GuestClient } from "../../../collab-web/src/lib/client";
import {
	guestContext,
	hostContext,
	joinRawGuest,
	runDeferred,
	sessionHeader,
	startHost,
} from "../helpers/tcodingagen21";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";

/** 96 × 16 KB ≈ 1.5 MB: several of the host's 512 KB chunks. */
const snapshot = {
	header: sessionHeader("sess-large"),
	entries: Array.from({ length: 96 }, (_, i): SessionEntry => ({
		type: "message",
		id: `e${i}`,
		parentId: i === 0 ? null : `e${i - 1}`,
		timestamp: "2026-06-20T00:00:00Z",
		message: { role: "user", content: "x".repeat(16 * 1024), timestamp: 0 },
	})),
};
let link: string;

beforeAll(async () => {
	installInMemoryRelay();
	link = (await startHost(hostContext({}, snapshot))).link;
});

afterAll(async () => {
	try {
		await runDeferred();
	} finally {
		uninstallInMemoryRelay();
	}
});

/** Guest whose replica activation is `switchSession`, recording UI side effects in `events`. */
function guestRecording(switchSession: () => Promise<boolean>, events: string[]): CollabGuestLink {
	const guest = new CollabGuestLink(
		guestContext({
			session: {
				switchSession,
				agent: {
					setModel: () => events.push("host-model"),
					setThinkingLevel: () => events.push("host-thinking"),
				},
			},
			clearTransientSessionUi: () => events.push("clear-transient-ui"),
			showStatus: (status: string) => events.push(`status:${status}`),
		}),
	);
	cleanups.push(() => guest.leave("test cleanup").catch(() => {}));
	return guest;
}

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("collab chunked welcome (#3144)", () => {
	it("delivers a small welcome before chunking the transcript across multiple frames", async () => {
		const frames: CollabFrame[] = [];
		const trainDone = Promise.withResolvers<void>();
		await joinRawGuest(link, {
			onFrame: frame => {
				frames.push(frame);
				if (frame.t === "snapshot-chunk" && frame.final) trainDone.resolve();
			},
		});
		await trainDone.promise;

		const welcomeIdx = frames.findIndex(f => f.t === "welcome");
		const welcome = frames[welcomeIdx];
		if (welcome?.t !== "welcome") throw new Error("expected welcome frame");
		expect(welcome.entryCount).toBe(snapshot.entries.length);
		expect(welcome.header.id).toBe(snapshot.header.id);
		// Inline transcript bytes were what spent the guest's 30s timeout in #3144.
		expect(JSON.stringify(welcome).length).toBeLessThan(JSON.stringify(snapshot).length / 10);

		// The host queues the train synchronously after the welcome: nothing interleaves.
		const train = frames.slice(welcomeIdx + 1);
		const chunks = train.filter(f => f.t === "snapshot-chunk");
		expect(chunks).toHaveLength(train.length);
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.map(c => c.final)).toEqual([...Array(chunks.length - 1).fill(false), true]);
		expect(chunks.flatMap(c => c.entries.map(e => e.id))).toEqual(snapshot.entries.map(e => e.id));
	});

	it("releases join ownership when the transport constructor rejects", async () => {
		const original = globalThis.WebSocket;
		const failure = new Error("transport setup failed");
		globalThis.WebSocket = class {
			constructor() {
				throw failure;
			}
		} as unknown as typeof WebSocket;
		const ctx = guestContext();
		const guest = new CollabGuestLink(ctx);
		try {
			await expect(guest.join(link)).rejects.toBe(failure);
			expect(ctx.collabGuest).toBeUndefined();
		} finally {
			globalThis.WebSocket = original;
			await guest.leave("test cleanup").catch(() => {});
		}
	});

	it("keeps full history as ordinary sealed JSON for a peer that advertises no extensions", async () => {
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		const key = await importRoomKey(parsed.key);
		const ws = new WebSocket(`${parsed.wsUrl}?role=guest`);
		ws.binaryType = "arraybuffer";
		cleanups.push(() => ws.close());
		const done = Promise.withResolvers<void>();
		const entries: string[] = [];
		let chain = Promise.resolve();
		ws.onopen = () => {
			void seal(key, { t: "hello", proto: COLLAB_PROTO, name: "old-client" }).then(bytes =>
				ws.send(packEnvelope(0, bytes)),
			);
		};
		ws.onmessage = event => {
			if (typeof event.data === "string") return;
			const envelope = unpackEnvelope(new Uint8Array(event.data as ArrayBuffer));
			if (!envelope) return;
			chain = chain
				.then(async () => {
					// The legacy decoder expects JSON, not a compression marker.
					const frame = JSON.parse(await openText(key, envelope.payload)) as CollabFrame;
					if (frame.t === "welcome") {
						expect(frame.snapshotStart).toBeUndefined();
						expect(frame.compression).toBeUndefined();
						expect(frame.entryCount).toBe(snapshot.entries.length);
					}
					if (frame.t === "snapshot-chunk") {
						entries.push(...frame.entries.map(entry => entry.id));
						if (frame.final) done.resolve();
					}
				})
				.catch(done.reject);
		};
		await done.promise;
		expect(entries).toEqual(snapshot.entries.map(entry => entry.id));
	});

	it("joins with a bounded tail then fetches the exact preceding slices through fetch-transcript", async () => {
		const parsed = parseCollabLink(link);
		if ("error" in parsed) throw new Error(parsed.error);
		const socket = new CollabSocket({ wsUrl: parsed.wsUrl, role: "guest", key: await importRoomKey(parsed.key) });
		cleanups.push(() => socket.close());
		const done = Promise.withResolvers<void>();
		let before = 0;
		let reqId = 0;
		let entries: SessionEntry[] = [];
		const fetchPrevious = (): void => {
			if (before === 0) {
				done.resolve();
				return;
			}
			socket.send({
				t: "fetch-transcript",
				reqId: ++reqId,
				agentId: "",
				fromByte: 0,
				history: { before, beforeId: entries[0]!.id },
			});
		};
		socket.onOpen = () =>
			socket.send({
				t: "hello",
				proto: COLLAB_PROTO,
				name: "tail-client",
				capabilities: { tail: true, compression: ["deflate"] },
			});
		socket.onFrame = frame => {
			try {
				if (frame.t === "welcome") {
					expect(frame.entryCount).toBe(snapshot.entries.length);
					expect(frame.snapshotStart).toBeGreaterThan(0);
					expect(frame.compression).toBe("deflate");
					before = frame.snapshotStart!;
				} else if (frame.t === "snapshot-chunk") {
					entries.push(...frame.entries);
					if (frame.final) {
						expect(entries.map(entry => entry.id)).toEqual(snapshot.entries.slice(before).map(entry => entry.id));
						fetchPrevious();
					}
				} else if (frame.t === "transcript") {
					expect(frame.error).toBeUndefined();
					const page = frame.history!;
					expect(page.before).toBe(before);
					expect(page.entries.map(entry => entry.id)).toEqual(
						snapshot.entries.slice(page.start, before).map(entry => entry.id),
					);
					entries = [...(page.entries as SessionEntry[]), ...entries];
					before = page.start;
					fetchPrevious();
				}
			} catch (error) {
				done.reject(error);
			}
		};
		socket.connect();
		await done.promise;
		expect(entries.map(entry => entry.id)).toEqual(snapshot.entries.map(entry => entry.id));
	});

	it("loads compressed tail history through the production browser guest and relay", async () => {
		const client = new GuestClient(link, "browser-tail-client");
		cleanups.push(() => client.close());
		const waitForSnapshot = (ready: () => boolean): Promise<void> => {
			const { promise, resolve } = Promise.withResolvers<void>();
			const unsubscribe = client.subscribe(() => {
				if (!ready()) return;
				unsubscribe();
				resolve();
			});
			cleanups.push(unsubscribe);
			if (ready()) {
				unsubscribe();
				resolve();
			}
			return promise;
		};
		client.connect();
		await waitForSnapshot(() => client.getSnapshot().phase === "live");
		const initial = client.getSnapshot();
		expect(initial.history.remaining).toBeGreaterThan(0);
		expect(initial.entries.map(entry => entry.id)).toEqual(
			snapshot.entries.slice(initial.history.remaining).map(entry => entry.id),
		);
		while (client.getSnapshot().history.remaining > 0) {
			const before = client.getSnapshot().history.remaining;
			client.loadEarlier();
			await waitForSnapshot(() => !client.getSnapshot().history.loading);
			const current = client.getSnapshot();
			expect(current.history.error).toBeNull();
			expect(current.history.remaining).toBeLessThan(before);
			expect(current.entries.map(entry => entry.id)).toEqual(
				snapshot.entries.slice(current.history.remaining).map(entry => entry.id),
			);
		}
		expect(client.getSnapshot().entries.map(entry => entry.id)).toEqual(snapshot.entries.map(entry => entry.id));
	});

	it("rejects the pending join when snapshot resume fails", async () => {
		const failure = new Error("replica write failed during snapshot resume");
		const writeSpy = spyOn(Bun, "write").mockRejectedValue(failure);
		cleanups.push(async () => writeSpy.mockRestore());
		const guest = guestRecording(async () => true, []);
		await expect(guest.join(link)).rejects.toThrow("replica write failed during snapshot resume");
	});

	it("does not clear the old guest session when replica activation is cancelled", async () => {
		const events: string[] = [];
		const guest = guestRecording(async () => false, events);
		guest.agentRegistry.register({
			id: "local-agent",
			displayName: "local",
			kind: "main",
			session: null,
			status: "running",
		});

		await expect(guest.join(link)).rejects.toThrow("Collab replica activation was cancelled");
		expect(guest.agentRegistry.get("local-agent")).toBeDefined();
		expect(events).not.toContain("clear-transient-ui");
		expect(events).not.toContain("status:Joined collab session");
	});

	it("applies host state only after the replica activates", async () => {
		const events: string[] = [];
		const guest = guestRecording(async () => {
			events.push("replica-activated");
			return true;
		}, events);

		await guest.join(link);
		const at = (event: string) => events.findIndex(e => e.startsWith(event));
		expect(at("replica-activated")).toBeGreaterThanOrEqual(0);
		expect(at("host-thinking")).toBeGreaterThan(at("replica-activated"));
		expect(at("status:Joined collab session")).toBeGreaterThan(at("host-thinking"));
	});
});
